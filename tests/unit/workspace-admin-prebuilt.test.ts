import { describe, it, expect } from "vitest";
import { workspaceAdmin } from "../../workers/agents/src/script-engine/prebuilt/workspace-admin.js";
import { verifyInternalRequest } from "@naelao/http";
import type { ScriptEngineEnv } from "../../workers/agents/src/script-engine/types.js";

// Generic workspace administration lets the Space Assistant scaffold projects —
// create/list/configure projects, and read the agent roster — as thin, HMAC-verified wrappers
// over the spaces worker's existing project routes. Mirrors the commerce prebuilt's verified-
// token precedent (tests/unit/commerce-prebuilt-hmac.test.ts).

const PLATFORM_SECRET = "test-platform-secret";

interface Call { method: string; url: string; headers: Record<string, string>; body: unknown }

function makeEnv(calls: Call[], responder?: (call: Call) => unknown): ScriptEngineEnv {
  const spacesWorker = {
    async fetch(reqInput: Request | string, init?: RequestInit) {
      const req = typeof reqInput === "string" ? new Request(reqInput, init) : reqInput;
      const headers: Record<string, string> = {};
      req.headers.forEach((v, k) => { headers[k] = v; });
      Object.defineProperty(headers, "request", { value: req.clone() });
      const body = await req.clone().json().catch(() => null);
      const call: Call = { method: req.method, url: req.url, headers, body };
      calls.push(call);
      const result = responder ? responder(call) : {};
      return Response.json(result ?? {});
    },
  };
  return {
    scriptsBucket: {} as never,
    spaceId: "space-1",
    tenantId: "tenant-1",
    platformSecret: PLATFORM_SECRET,
    spacesWorker: spacesWorker as unknown as Fetcher,
  } as unknown as ScriptEngineEnv;
}

const noopRun = async () => ({});

describe("workspace-admin prebuilt", () => {
  it("project.list mints a verified internal token and reads the space's projects", async () => {
    const calls: Call[] = [];
    const env = makeEnv(calls, () => ({ data: [{ id: "proj-1", name: "Inbox" }] }));
    const result = await workspaceAdmin.operations["project.list"]!({}, { env, run: noopRun });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.url).toContain("/spaces/space-1/projects");
    const token = calls[0]!.headers["x-naelao-internal-token"];
    expect(await verifyInternalRequest((calls[0]!.headers as unknown as { request: Request }).request.clone(), "tenant-1", PLATFORM_SECRET)).toBe(true);
    expect(result).toEqual({ data: [{ id: "proj-1", name: "Inbox" }] });
  });

  it("agent.list reads the space's agent-definitions with an explicit space_id", async () => {
    const calls: Call[] = [];
    const env = makeEnv(calls, () => ({ data: [] }));
    await workspaceAdmin.operations["agent.list"]!({}, { env, run: noopRun });

    expect(calls[0]!.url).toContain("/spaces/space-1/agent-definitions?space_id=space-1");
  });

  it("project.configure requires project_id and PATCHes the right project", async () => {
    const calls: Call[] = [];
    const env = makeEnv(calls);
    await expect(workspaceAdmin.operations["project.configure"]!({ name: "New Name" }, { env, run: noopRun }))
      .rejects.toThrow(/project_id/);

    await workspaceAdmin.operations["project.configure"]!({ project_id: "proj-1", name: "New Name" }, { env, run: noopRun });
    expect(calls[0]!.method).toBe("PATCH");
    expect(calls[0]!.url).toContain("/spaces/space-1/projects/proj-1");
    expect(calls[0]!.body).toEqual({ name: "New Name" });
  });

  // The ad-hoc counterpart to create_from_template: what "New project" in the shell does, for
  // anything the template catalogue has no entry for.
  describe("project.create", () => {
    it("creates a plain named project", async () => {
      const calls: Call[] = [];
      const env = { ...makeEnv(calls, () => ({ id: "proj-new", name: "Q3 Marketing" })), userId: "owner-1" } as ScriptEngineEnv;
      const result = await workspaceAdmin.operations["project.create"]!(
        { name: "Q3 Marketing", description: "campaign planning" },
        { env, run: noopRun }
      );
      expect(result).toEqual({ id: "proj-new", name: "Q3 Marketing" });
      expect(calls).toHaveLength(1);
      expect(calls[0]!.method).toBe("POST");
      expect(calls[0]!.url).toContain("/spaces/space-1/projects");
      expect(calls[0]!.body).toEqual({ name: "Q3 Marketing", description: "campaign planning" });
      expect(await verifyInternalRequest((calls[0]!.headers as unknown as { request: Request }).request.clone(), "tenant-1", PLATFORM_SECRET)).toBe(true);
    });

    it("requires a human owner and rejects legacy visibility options", async () => {
      const calls: Call[] = [];
      const systemEnv = makeEnv(calls);
      await expect(workspaceAdmin.operations["project.create"]!({ name: "Orphan" }, { env: systemEnv, run: noopRun }))
        .rejects.toThrow(/person must own/);
      const ownerEnv = { ...makeEnv(calls), userId: "owner-1" } as ScriptEngineEnv;
      await expect(workspaceAdmin.operations["project.create"]!({ name: "Public", visibility: "public" }, { env: ownerEnv, run: noopRun }))
        .rejects.toThrow(/visibility.*can no longer be configured/);
      expect(calls).toHaveLength(0);
    });

    it("requires a non-blank name", async () => {
      const env = makeEnv([]);
      await expect(workspaceAdmin.operations["project.create"]!({}, { env, run: noopRun })).rejects.toThrow(/requires name/);
      await expect(workspaceAdmin.operations["project.create"]!({ name: "   " }, { env, run: noopRun })).rejects.toThrow(/requires name/);
    });

    it("passes through agent bindings without a visibility field", async () => {
      const calls: Call[] = [];
      const env = { ...makeEnv(calls, () => ({ id: "p" })), userId: "owner-1" } as ScriptEngineEnv;
      await workspaceAdmin.operations["project.create"]!(
        { name: "Support", default_agent_id: "a1", allowed_agent_ids: ["a1", "a2"] },
        { env, run: noopRun }
      );
      expect(calls[0]!.body).toEqual({
        name: "Support", default_agent_id: "a1", allowed_agent_ids: ["a1", "a2"],
      });
    });
  });

  it("does not expose legacy project member operations", () => {
    expect(workspaceAdmin.operations).not.toHaveProperty("project.list_members");
    expect(workspaceAdmin.operations).not.toHaveProperty("project.add_member");
    expect(workspaceAdmin.operations).not.toHaveProperty("project.remove_member");
  });

  // Bot creation needs a real owner, so system jobs cannot create ownerless bots.
  describe("acting user", () => {
    it("forwards x-naelao-user-id on project.create when the run has one", async () => {
      const calls: Call[] = [];
      const env = { ...makeEnv(calls, () => ({ id: "p" })), userId: "end-user-7" } as ScriptEngineEnv;
      await workspaceAdmin.operations["project.create"]!({ name: "Mine" }, { env, run: noopRun });
      expect(calls[0]!.headers["x-naelao-user-id"]).toBe("end-user-7");
    });

    it("refuses to create an ownerless bot from a system run", async () => {
      const calls: Call[] = [];
      const env = makeEnv(calls, () => ({ id: "p" })); // no userId
      await expect(workspaceAdmin.operations["project.create"]!({ name: "Seeded" }, { env, run: noopRun }))
        .rejects.toThrow(/person must own/);
      expect(calls).toHaveLength(0);
    });
  });

  it("throws a clear error when the spaces worker binding is missing", async () => {
    const env = { scriptsBucket: {} as never, spaceId: "space-1", tenantId: "tenant-1", platformSecret: PLATFORM_SECRET } as unknown as ScriptEngineEnv;
    await expect(workspaceAdmin.operations["project.list"]!({}, { env, run: noopRun })).rejects.toThrow(/spaces worker binding/);
  });
});
