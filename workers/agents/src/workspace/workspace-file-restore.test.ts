import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { describe, expect, it, vi } from "vitest";

const calls: Array<{ path: string; body?: Record<string, unknown> }> = [];
const content = new TextEncoder().encode("old text");
vi.mock("./workspace-client.js", () => ({
  workspaceCoordinatorRequest: vi.fn(async (_env: unknown, _scope: unknown, path: string, init: { body?: Record<string, unknown> }) => {
    calls.push({ path, ...(init.body ? { body: init.body } : {}) });
    if (path.startsWith("/v1/read")) return Response.json({ entries: [{ path: "a.txt", sha256: await hash(content), objectKey: "k" }] });
    if (path.startsWith("/v1/head")) return Response.json({ head: { revision: 5 } });
    if (path === "/v1/open") return Response.json({ session: { id: "ws_1", fence: 1 }, head: { revision: 5 } });
    return Response.json({ publication: { revision: 6, status: "published" } });
  }),
}));
import { handleWorkspaceFileRestore } from "./workspace-checked-publish-route.js";

async function hash(bytes: Uint8Array) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
}
const scope = { tenantId: "t", spaceId: "s", projectId: "p", jurisdiction: "global" };
async function restore(env: Record<string, unknown>, path = "a.txt") {
  return handleWorkspaceFileRestore(new Request("http://agents/restore", {
    method: "POST", headers: { "x-naelao-tenant-id": "t", "x-naelao-internal-token": await mintInternalToken("secret", "t") },
    body: JSON.stringify({ scope, actorId: "u", path, revision: 2, expectedHash: "b".repeat(64), idempotencyKey: "restore-1" }),
  }), env as never);
}
const env = { PLATFORM_SECRET: "secret", UNIFIED_WORKSPACE_ENABLED: "true", SCRIPTS_R2: { get: async () => ({ arrayBuffer: async () => content.buffer }) } };

describe("D15.M1.6 file restore", () => {
  it("publishes the old content as a new revision, guarded by the content the person saw", async () => {
    calls.length = 0;
    expect((await restore(env)).status).toBe(200);
    const stage = calls.find(call => call.path === "/v1/stage")!.body!.changes as Array<Record<string, unknown>>;
    expect(stage[0]).toMatchObject({ path: "a.txt", expectedHash: "b".repeat(64), contentBase64: btoa("old text") });
    expect(calls.some(call => call.path === "/v1/checkpoint")).toBe(true);
  });
  it("D14-07: a v2-signed restore publishes too (the publish it builds is signed again)", async () => {
    const request = await signInternalRequest(new Request("http://agents/restore", { method: "POST", headers: { "x-naelao-tenant-id": "t" },
      body: JSON.stringify({ scope, actorId: "u", path: "a.txt", revision: 2, expectedHash: "b".repeat(64), idempotencyKey: "restore-2" }) }), "secret");
    expect((await handleWorkspaceFileRestore(request, env as never)).status).toBe(200);
  });
  it("writes nothing for a missing file or with the workspace switched off", async () => {
    calls.length = 0;
    expect((await restore(env, "gone.txt")).status).toBe(404);
    expect((await restore({ ...env, UNIFIED_WORKSPACE_ENABLED: "false" })).status).toBe(423);
    expect(calls.some(call => call.path === "/v1/stage")).toBe(false);
  });
});
