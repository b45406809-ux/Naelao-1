import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

// A private chat (thread tier_4_scratchpad) serves reads only to its creator; SpaceDO answers any other read,
// including one that names nobody, with 404. Every transcript read a run makes must name the person it acts for.
function agent() {
  const reads: Array<string | null> = [];
  const messages = [{ id: "m1", role: "user", content: "my number is 40917", created_at: new Date(1_700_000_000_000).toISOString() }];
  const instance = new NaelaoAgentDO(
    { storage: createDOStorage(), id: { toString: () => "agent" }, waitUntil: () => undefined } as never,
    { PLATFORM_SECRET: "private-chat-test-secret", SPACES_WORKER: { async fetch(request: Request) {
      const actor = request.headers.get("x-naelao-user-id");
      reads.push(actor);
      return actor === "creator" ? Response.json({ data: messages }) : Response.json({ error_code: "not_found" }, { status: 404 });
    } } } as never,
  );
  return { reads, internals: instance as unknown as {
    loadConversationContext: (spaceId: string, projectId: string, sessionId: string, tenantId: string, processor?: unknown, window?: number, actorUserId?: string) =>
      Promise<{ recent: Array<{ content: string }> } | undefined>;
  }, instance };
}

describe("a run in a private chat reads its own history", () => {
  it("names the acting person, and gets nothing without one", async () => {
    const { internals, instance, reads } = agent();
    await instance.fetch(new Request("http://agent/initialize"));
    reads.length = 0;
    const context = await internals.loadConversationContext("space-1", "p1", "session-1", "tenant-1", undefined, 1_048_576, "creator");
    expect(context?.recent.map((m) => m.content)).toContain("my number is 40917");
    expect(reads).toEqual(["creator"]);
    expect(await internals.loadConversationContext("space-1", "p1", "session-1", "tenant-1", undefined, 1_048_576)).toBeUndefined();
  });
});

describe("a chat tied to no project, run under the Space bot's project", () => {
  it("still reads its history, and another project's run does not", async () => {
    const asked: string[] = [];
    const instance = new NaelaoAgentDO(
      { storage: createDOStorage(), id: { toString: () => "agent" }, waitUntil: () => undefined } as never,
      { PLATFORM_SECRET: "private-chat-test-secret", SPACES_WORKER: { async fetch(request: Request) {
        const url = new URL(request.url);
        if (url.pathname.endsWith("/space-bot")) return Response.json({ id: "bot-project", role: "space" });
        const project = url.searchParams.get("scope_project_id")!;
        asked.push(project);
        return project === "" ? Response.json({ data: [{ id: "m1", role: "user", content: "run the long job", created_at: new Date(1_700_000_000_000).toISOString() }] })
          : Response.json({ error_code: "not_found" }, { status: 404 });
      } } } as never,
    );
    const internals = instance as unknown as { loadConversationContext: (spaceId: string, projectId: string, sessionId: string, tenantId: string) =>
      Promise<{ recent: Array<{ content: string }> } | undefined> };
    await instance.fetch(new Request("http://agent/initialize"));
    const context = await internals.loadConversationContext("space-1", "bot-project", "session-1", "tenant-1");
    expect(context?.recent.map((m) => m.content)).toContain("run the long job");
    expect(asked).toEqual(["bot-project", ""]);
    expect(await internals.loadConversationContext("space-1", "other-project", "session-1", "tenant-1")).toBeUndefined();
  });
});
