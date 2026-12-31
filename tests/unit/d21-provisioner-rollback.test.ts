import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WORKSPACE_MANIFEST } from "../../workers/spaces/src/workspace-manifest.js";
import worker, { provisionSpace, type Env } from "../../workers/provisioner/src/index.js";

// D21.M2.1: a step that fails part-way is rolled back, not only a step that completed.

const SPACE = "space-abcdef12";
const SLUG = "acme-space-ab";

interface Options { agents?: boolean; failKvPut?: string; failR2Put?: string }

function harness(options: Options = {}) {
  const kv = new Map<string, string>();
  const r2 = new Set<string>();
  const definitions = new Set<string>();
  const manifest = {
    ...WORKSPACE_MANIFEST,
    backend: { ...WORKSPACE_MANIFEST.backend, r2Prefixes: ["kb", "files"], scriptAgentsEnabled: options.agents ?? false },
    ui: {
      ...WORKSPACE_MANIFEST.ui,
      externalPortal: { enabled: true, templateId: "t", defaultSlug: "acme", deploymentType: "cf-pages", customDomain: false, authModel: "public" },
    },
  };
  const env = {
    ENVIRONMENT: "test",
    PLATFORM_SECRET: "provisioner-test-secret",
    PLATFORM_DB: {
      prepare: (query: string) => ({
        bind: (...args: unknown[]) => ({
          first: async () => query.includes("RETURNING lease_token") ? { lease_token: args[2] } : { status: "provisioning" },
          run: async () => ({ meta: { changes: 1 } }),
        }),
      }),
    },
    SPACES_KV: { put: async () => {}, delete: async () => {} },
    PORTAL_KV: {
      put: async (key: string, value: string) => {
        if (options.failKvPut && key.startsWith(options.failKvPut)) throw new Error("injected kv put");
        kv.set(key, value);
      },
      get: async (key: string, type?: string) => {
        const value = kv.get(key);
        return value === undefined ? null : type === "json" ? JSON.parse(value) : value;
      },
      delete: async (key: string) => { kv.delete(key); },
    },
    SCRIPTS_R2: {
      put: async (key: string) => {
        if (options.failR2Put && key.includes(options.failR2Put)) throw new Error("injected r2 put");
        r2.add(key);
      },
      list: async () => ({ objects: [...r2].map((key) => ({ key })), truncated: false }),
      delete: async (keys: string[]) => { keys.forEach((key) => r2.delete(key)); },
    },
    SPACES_WORKER: {
      fetch: async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (path === "/internal/space-types/workspace") return Response.json(manifest);
        if (request.method === "GET" && path.endsWith("/agent-definitions")) {
          return Response.json({ data: [...definitions].map((id) => ({ id })) });
        }
        if (request.method === "DELETE" && path.includes("/agent-definitions/")) {
          definitions.delete(decodeURIComponent(path.split("/").pop()!));
        }
        // Fail after the portal step so a full rollback runs.
        if (path.startsWith("/internal/space-types-record-install/")) return new Response("down", { status: 503 });
        return new Response(null, { status: 200 });
      },
    },
  } as unknown as Env;
  const provision = () => provisionSpace({
    type: "space_provision", spaceId: SPACE, tenantId: "tenant-a", spaceTypeId: "workspace",
    spaceName: "Acme", requestedAt: "2026-10-21T00:00:00.000Z",
  }, env);
  return { env, kv, r2, definitions, provision };
}

describe("D21 rollback of partly completed steps", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("removes both portal keys after a later step fails", async () => {
    const h = harness();
    await expect(h.provision()).rejects.toThrow("space_type_install_record_failed");
    expect([...h.kv.keys()]).toEqual([]);
  });

  it.each(["portal-slug:", "portal-space:"])("leaves no portal key when the %s write fails", async (failKvPut) => {
    const h = harness({ failKvPut });
    await expect(h.provision()).rejects.toThrow("injected kv put");
    expect([...h.kv.keys()]).toEqual([]);
  });

  it("keeps a slug key that points at another Space", async () => {
    const h = harness({ failKvPut: "portal-slug:" });
    h.kv.set(`portal-slug:${SLUG}`, "other-space");
    await expect(h.provision()).rejects.toThrow("injected kv put");
    expect([...h.kv.entries()]).toEqual([[`portal-slug:${SLUG}`, "other-space"]]);
  });

  it("keeps another Space's slug key on deprovision", async () => {
    const h = harness();
    h.kv.set(`portal-slug:${SLUG}`, "other-space");
    h.kv.set(`portal-space:${SPACE}`, JSON.stringify({ slug: SLUG }));
    const message = { body: { type: "space_deprovision", spaceId: SPACE, tenantId: "tenant-a", spaceTypeId: "workspace", spaceName: "Acme", requestedAt: "2026-10-21T00:00:00.000Z" }, ack: vi.fn(), retry: vi.fn() };
    await worker.queue!({ messages: [message] } as never, h.env, {} as ExecutionContext);
    expect(message.ack).toHaveBeenCalled();
    expect([...h.kv.entries()]).toEqual([[`portal-slug:${SLUG}`, "other-space"]]);
  });

  it("cleans up agent definitions when the agent install fails part-way", async () => {
    // No AGENTS_WORKER: the install throws. The definition stands for a write that landed before the failure.
    const h = harness({ agents: true });
    h.definitions.add(`${SPACE}:naelao`);
    await expect(h.provision()).rejects.toThrow("agent_config_lock_unavailable");
    expect([...h.definitions]).toEqual([]);
  });

  it("removes the workspace objects written before a prefix write failed", async () => {
    const h = harness({ failR2Put: "/files/" });
    await expect(h.provision()).rejects.toThrow("injected r2 put");
    expect([...h.r2]).toEqual([]);
  });
});
