import { describe, expect, it, vi } from "vitest";
import { buildProjectMemoryStore } from "../project-memory-client.js";
import { sharedProjectMemory } from "./shared-project-memory.js";

// P24.09d: the shared Project's memory is addressed by the Project's id, with no person and no bot in the call.
describe("shared Project memory", () => {
  it("writes and reads under the Project only, turns a note into a fact, and never deletes", async () => {
    const calls: Array<{ method: string; url: URL; body: Record<string, string> | null }> = [];
    const spacesWorker = { fetch: vi.fn(async (request: Request) => {
      calls.push({ method: request.method, url: new URL(request.url), body: request.method === "POST" ? await request.json() as Record<string, string> : null });
      return Response.json(request.method === "GET" ? { data: [] } : { id: "f1" });
    }) } as unknown as Fetcher;
    const memory = sharedProjectMemory(buildProjectMemoryStore({ spacesWorker, platformSecret: "s", mintInternalToken: async () => "t",
      spaceId: "sp", tenantId: "t", projectId: "shp", roleRank: () => 0 }));

    await memory.remember({ userId: "alex", text: "We ship on Friday" });
    await memory.recall({ userId: "alex", text: "ship" });
    await memory.forget("f1", "alex");

    expect(calls.map((call) => call.method)).toEqual(["POST", "GET"]);
    for (const call of calls) {
      expect(call.url.pathname).toBe("/spaces/sp/projects/shp/memory/facts");
      expect(call.url.searchParams.has("user_id")).toBe(false);
    }
    expect(calls[0]!.body).toEqual({ entity: "We ship on Friday", relation: "note", attribute: "We ship on Friday" });
  });
});
