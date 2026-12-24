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
      spaceId: "sp", tenantId: "t", projectId: "shp", roleRank: () => 0, sharedRun: true }));

    await memory.remember({ userId: "alex", text: "We ship on Friday" });
    await memory.recall({ userId: "alex", text: "ship" });
    await memory.forget("f1", "alex");

    expect(calls.map((call) => call.method)).toEqual(["POST", "GET", "GET"]);
    expect(calls[2]!.url.searchParams.get("list")).toBe("true");
    for (const call of calls) {
      expect(call.url.searchParams.get("shared_run")).toBe("1");
      expect(call.url.pathname).toBe("/spaces/sp/projects/shp/memory/facts");
      expect(call.url.searchParams.has("user_id")).toBe(false);
    }
    expect(calls[0]!.body).toEqual({ entity: "We ship on Friday", relation: "note", attribute: "We ship on Friday" });
  });
});

describe("shared Project recall", () => {
  it("returns the latest notes even when none shares a word with the question", async () => {
    const spacesWorker = { fetch: async (request: Request) => Response.json({ data: new URL(request.url).searchParams.get("list") === "true"
      ? [{ id: "f1", entity: "code", relation: "note", attribute: "PELICAN", trust_score: 1, relevance_score: 1 }] : [] }) } as unknown as Fetcher;
    const memory = sharedProjectMemory(buildProjectMemoryStore({ spacesWorker, platformSecret: "s", mintInternalToken: async () => "t",
      spaceId: "sp", tenantId: "t", projectId: "shp", roleRank: () => 0 }));
    expect((await memory.recall({ text: "what should I say at the door?" })).map((fact) => fact.text)).toEqual(["code note PELICAN"]);
  });
});

describe("shared Project save", () => {
  it("fails out loud when the Project's store refuses the note", async () => {
    const memory = sharedProjectMemory(buildProjectMemoryStore({ spacesWorker: { fetch: async () => Response.json({}, { status: 404 }) } as unknown as Fetcher,
      platformSecret: "s", mintInternalToken: async () => "t", spaceId: "sp", tenantId: "t", projectId: "shp", roleRank: () => 0 }));
    await expect(memory.remember({ text: "We ship on Friday" })).rejects.toThrow("project_memory_not_saved");
  });
});
