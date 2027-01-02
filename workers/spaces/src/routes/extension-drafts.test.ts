import { readFileSync } from "node:fs";
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { describe, expect, it, vi } from "vitest";
import spacesWorker from "../index.js";

const secret = "extension-draft-test-secret";
// Relative to this file, so the test passes from this Worker and from the repository root (as CI runs it).
const example = (name: string) => readFileSync(new URL(`../../../../packages/sdk/examples/support-desk/${name}`, import.meta.url), "utf8");
const manifest = JSON.parse(example("manifest.json"));
const artifacts = { "./board.html": example("board.html"), "./chase.ts": example("chase.ts") };

function setup(enabled = true) {
  const store = new Map<string, string>(), keys: unknown[][] = [], releases: Array<Record<string, unknown>> = [];
  const env = {
    PLATFORM_SECRET: secret, EXTENSION_DRAFTS_ENABLED: enabled ? "true" : "false",
    SCRIPTS_R2: {
      get: async (key: string) => store.has(key) ? { size: new TextEncoder().encode(store.get(key)!).byteLength, text: async () => store.get(key)!,
        arrayBuffer: async () => new TextEncoder().encode(store.get(key)!).buffer } : null,
      head: async () => null, put: async (key: string, value: string) => { store.set(key, value); },
      delete: async (key: string) => { store.delete(key); },
      list: async ({ prefix }: { prefix: string }) => ({ objects: [...store.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })) }),
    },
    PLATFORM_DB: { prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({
      run: async () => { keys.push(values); return { meta: { changes: 1 } }; },
      first: async () => sql.includes("extension_publisher_keys")
        ? { publisher_id: keys[0]?.[2], public_key_b64url: keys[0]?.[4] } : { id: "space-a", found: 1 },
    }) }) },
    AGENTS_WORKER: { fetch: vi.fn(async () => Response.json({ valid: true, source: "export async function execute(){}", digest: "a".repeat(64) })) },
    BILLING_WORKER: { fetch: async () => Response.json({ recorded: true }) },
    SPACE_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith("/automation-access")) return Response.json({ can_manage: true });
      if (path === "/extension-installations") return Response.json({ installations: [] });
      if (path === "/extensions") releases.push(await request.json());
      return Response.json({ installed: true, installationId: "i" }, { status: 201 });
    } }) },
  } as never;
  const call = async (method: string, path: string, body?: unknown, role = "owner") => spacesWorker.fetch(await signInternalRequest(new Request(
    `https://spaces.test${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}), headers: { "content-type": "application/json",
      "x-naelao-internal-token": await mintInternalToken(secret, "tenant-a"), "x-naelao-tenant-id": "tenant-a",
      "x-naelao-user-id": "owner-a", "x-naelao-role": role } }), secret), env);
  return { call, store, keys, releases };
}
const root = "/spaces/space-a/projects/project-a/extension-drafts";
const internal = `/internal${root}`;

describe("extension drafts", () => {
  it("saves what a bot wrote, shows what it can access, and signs it only when a person adds it", async () => {
    const h = setup();
    const saved = await h.call("POST", internal, { manifest, artifacts });
    expect(saved.status).toBe(201);
    expect(h.keys).toEqual([]);
    const listed = await (await h.call("GET", root)).json() as { drafts: Array<{ draft_id: string; sha256: string; access: Array<{ kind: string }> }> };
    const draft = listed.drafts[0]!;
    expect(draft.access.map(line => line.kind)).toEqual(["screens", "tables", "screen_saves", "workflow_tools", "timer"]);
    expect((await h.call("POST", `${root}/${draft.draft_id}/install`, { sha256: "0".repeat(64) })).status).toBe(409);
    const installed = await h.call("POST", `${root}/${draft.draft_id}/install`, { sha256: draft.sha256 });
    // The mock has no release attestation, so the route stops there, after every check and the install itself.
    expect(await installed.text()).toContain("extension_runtime_release_attestation_unavailable");
    expect(h.keys[0]![2]).toBe("pub_self");
    expect(h.releases[0]).toMatchObject({ publisherId: "pub_self", projectId: "project-a", installedBy: "owner-a" });
  });

  it("names what is wrong with a bad draft and stores nothing", async () => {
    const h = setup();
    const response = await h.call("POST", internal, { manifest: { ...manifest, capabilityRequirements: ["extension.workflow"] }, artifacts });
    expect(await response.json()).toMatchObject({ error_code: "project_bundle_capability_declaration_mismatch" });
    expect(h.store.size).toBe(0);
  });

  it("refuses a draft that reaches past screens, its own tables and no-send workflows", async () => {
    const h = setup();
    const withTool = { ...manifest, bundle: { ...manifest.bundle, primitives: manifest.bundle.primitives.map((part: { kind: string; toolNames?: string[] }) =>
      part.kind === "workflow" ? { ...part, toolNames: [...part.toolNames!, "mcp.call"] } : part) } };
    const timerless = { ...withTool, capabilityRequirements: manifest.capabilityRequirements.filter((name: string) => name !== "extension.workflow.schedule"),
      bundle: { ...withTool.bundle, primitives: withTool.bundle.primitives.map(({ schedule: _schedule, ...part }: { schedule?: string }) => part) } };
    expect(await (await h.call("POST", internal, { manifest: timerless, artifacts })).json()).toMatchObject({ error_code: "extension_draft_tool_not_allowed" });
    const withSettings = { ...manifest, bundle: { ...manifest.bundle, connections: [{ id: "c", provider: "telegram", required: true, purpose: "x" }] } };
    expect((await h.call("POST", internal, { manifest: withSettings, artifacts })).status).toBe(400);
    expect(h.store.size).toBe(0);
  });

  it("is off unless switched on, and a member cannot add a draft", async () => {
    expect((await setup(false).call("POST", internal, { manifest, artifacts })).status).toBe(404);
    const h = setup();
    await h.call("POST", internal, { manifest, artifacts });
    expect((await h.call("GET", root, undefined, "member")).status).toBe(403);
  });
});
