import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

type Message = { id: string; role: string; content: string; created_at: string };

function transcript(count: number, content = (index: number) => `Message ${index + 1}`): Message[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `message-${index + 1}`,
    role: index % 2 ? "assistant" : "user",
    content: content(index),
    created_at: new Date(1_700_000_000_000 + index).toISOString(),
  }));
}

async function agentFor(all: Message[]) {
  const storage = createDOStorage();
  const background: Promise<unknown>[] = [];
  const agent = new NaelaoAgentDO(
    { storage, id: { toString: () => "agent" }, waitUntil: (promise: Promise<unknown>) => { background.push(promise); } } as never,
    {
      PLATFORM_SECRET: "auto-compaction-test-secret",
      SPACES_WORKER: {
        async fetch(request: Request) {
          const url = new URL(request.url);
          const beforeId = url.searchParams.get("before_id");
          const beforeIndex = beforeId ? Number(beforeId.replace("message-", "")) - 1 : all.length;
          return Response.json({ data: all.slice(Math.max(0, beforeIndex - 500), beforeIndex) });
        },
      },
    } as never
  );
  await agent.fetch(new Request("http://agent/initialize"));
  const internals = agent as unknown as {
    loadConversationContext: (spaceId: string, projectId: string, sessionId: string, tenantId: string, processor?: unknown, window?: number) =>
      Promise<{ recent: Array<{ content: string }>; summary: string; compacted: boolean } | undefined>;
    compactConversationForSession: (spaceId: string, projectId: string, sessionId: string, tenantId: string, processor?: unknown) =>
      Promise<{ summarized_messages: number; already_current: boolean } | undefined>;
    conversationCompactions: Map<string, Promise<unknown>>;
  };
  const storedSummary = () => storage.sql
    .exec<{ summary: string; covered_through_id: string }>("SELECT summary, covered_through_id FROM conversation_summaries WHERE session_id=?", "session-1")
    .toArray()[0];
  return { internals, background, storedSummary };
}

function gatedProcessor() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const calls: string[] = [];
  return {
    calls,
    release: () => release(),
    processor: {
      async summarize(input: { text: string }) {
        calls.push(input.text);
        await gate;
        return { text: `Summary after ${calls.length} call(s)`, usage: {} };
      },
      async extract() { throw new Error("unused"); },
      async compress() { throw new Error("unused"); },
    },
  };
}

const ONE_MILLION = 1_048_576;

describe("auto compaction", () => {
  it("summarizes dropped messages in the background without holding up the turn", async () => {
    const { internals, background, storedSummary } = await agentFor(transcript(60));
    const gated = gatedProcessor();

    // The summary call is blocked, yet the turn's context is returned.
    const context = await internals.loadConversationContext("space-1", "", "session-1", "tenant-1", gated.processor, ONE_MILLION);
    expect(context?.recent.at(-1)?.content).toBe("Message 60");
    expect(context?.compacted).toBe(true);
    expect(background).toHaveLength(1);
    expect(storedSummary()).toBeUndefined();

    gated.release();
    await background[0];
    // 60 messages, 30 visible: the 30 the model can no longer see, plus the older 20 of the visible ones.
    expect(storedSummary()).toMatchObject({ summary: "Summary after 1 call(s)", covered_through_id: "message-50" });

    const next = await internals.loadConversationContext("space-1", "", "session-1", "tenant-1", gated.processor, ONE_MILLION);
    expect(next?.summary).toBe("Summary after 1 call(s)");
    expect(next?.recent[0]?.content).toBe("Message 31");
  });

  it("rewrites the summary about every 20 messages, not on every turn, and never leaves a message in neither place", async () => {
    const all = transcript(60);
    const { internals, background, storedSummary } = await agentFor(all);
    const gated = gatedProcessor();
    gated.release();
    const turn = async () => {
      const context = await internals.loadConversationContext("space-1", "", "session-1", "tenant-1", gated.processor, ONE_MILLION);
      await Promise.all(background);
      return context;
    };
    await turn();
    const longer = transcript(120);
    for (let count = 62; count <= 120; count += 2) {
      all.push(...longer.slice(count - 2, count));
      await turn();
      const covered = Number(storedSummary()!.covered_through_id.replace("message-", ""));
      expect(covered).toBeGreaterThanOrEqual(count - 30);
      expect(covered).toBeLessThan(count);
    }
    // 60 more messages: 2 passes instead of 30, and each reads only messages no earlier pass has read.
    expect(gated.calls).toHaveLength(3);
    for (const message of all.slice(0, 90)) expect(gated.calls.filter((text) => new RegExp(`${message.content}\\b`).test(text))).toHaveLength(1);
  });

  it("runs one pass per session even when turns arrive while it is still running", async () => {
    const { internals, background } = await agentFor(transcript(60));
    const gated = gatedProcessor();
    await internals.loadConversationContext("space-1", "", "session-1", "tenant-1", gated.processor, ONE_MILLION);
    await internals.loadConversationContext("space-1", "", "session-1", "tenant-1", gated.processor, ONE_MILLION);
    expect(background).toHaveLength(1);
    gated.release();
    await background[0];
    expect(gated.calls).toHaveLength(1);
    expect(internals.conversationCompactions.size).toBe(0);
  });

  it("does not summarize messages that are still inside the model's window", async () => {
    // 20 short messages fit the window whole: nothing to summarize, no paid call.
    const { internals, background } = await agentFor(transcript(20));
    const gated = gatedProcessor();
    gated.release();
    const context = await internals.loadConversationContext("space-1", "", "session-1", "tenant-1", gated.processor, ONE_MILLION);
    expect(context?.compacted).toBe(false);
    expect(background).toHaveLength(0);
    expect(gated.calls).toHaveLength(0);
  });

  it("makes a manual compact wait for the running auto pass instead of racing it", async () => {
    const { internals, background } = await agentFor(transcript(60));
    const gated = gatedProcessor();
    await internals.loadConversationContext("space-1", "", "session-1", "tenant-1", gated.processor, ONE_MILLION);
    const manual = internals.compactConversationForSession("space-1", "", "session-1", "tenant-1", gated.processor);
    gated.release();
    await background[0];
    // The auto pass already covered the archive, so the manual request finds it current.
    await expect(manual).resolves.toMatchObject({ already_current: true, summarized_messages: 50 });
    expect(gated.calls).toHaveLength(1);
  });

  it("keeps a long pasted message whole in the recent window on the next turn", async () => {
    const brief = `Brief: ${"requirement ".repeat(3_000)}`; // about 36,000 characters
    const { internals } = await agentFor([
      { id: "message-1", role: "user", content: brief, created_at: new Date(1_700_000_000_000).toISOString() },
      { id: "message-2", role: "assistant", content: "Read it.", created_at: new Date(1_700_000_000_001).toISOString() },
      { id: "message-3", role: "user", content: "Now list section 3.", created_at: new Date(1_700_000_000_002).toISOString() },
    ]);
    const context = await internals.loadConversationContext("space-1", "", "session-1", "tenant-1", undefined, ONE_MILLION);
    expect(context?.recent[0]?.content).toBe(brief);
  });
});
