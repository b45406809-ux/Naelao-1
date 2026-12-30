import { describe, expect, it } from "vitest";
import { RUN_BROKE_REPLY, saveUsageLimitReply, USAGE_LIMIT_REPLY } from "./usage-limit-reply.js";

const fixture = (status = 201) => {
  const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
  const env = { PLATFORM_SECRET: "s", SPACES_WORKER: { fetch: async (r: Request) => {
    sent.push({ url: r.url, body: await r.json() as Record<string, unknown> });
    return new Response("{}", { status });
  } } as unknown as Fetcher };
  return { env, sent };
};
const input = { tenantId: "t", spaceId: "space-a", sessionId: "sess-1", agentId: "bot-1", runId: "run-1" };

describe("usage limit reply", () => {
  it("saves one assistant reply in the refused session", async () => {
    const { env, sent } = fixture();
    expect(await saveUsageLimitReply(env, { ...input, body: { error_code: "quota_exceeded" } })).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toContain("/spaces/space-a/sessions/sess-1/messages");
    expect(sent[0]!.body).toMatchObject({ role: "assistant", content: USAGE_LIMIT_REPLY, agent_id: "bot-1", client_message_id: "run:run-1" });
  });

  it("writes nothing for other failures or a delegated worker's session, and never throws", async () => {
    const { env, sent } = fixture();
    expect(await saveUsageLimitReply(env, { ...input, body: { error_code: "tenant_suspended" } })).toBe(false);
    expect(await saveUsageLimitReply(env, { ...input, body: null })).toBe(false);
    expect(await saveUsageLimitReply(env, { ...input, sessionId: "subagent-1", body: { error_code: "quota_exceeded" } })).toBe(false);
    expect(sent).toHaveLength(0);
    expect(await saveUsageLimitReply(fixture(503).env, { ...input, body: { error_code: "quota_exceeded" } })).toBe(false);
  });

  it("tells the person when a run broke part way", async () => {
    const { env, sent } = fixture();
    expect(await saveUsageLimitReply(env, { ...input, body: null, status: 500 })).toBe(true);
    expect(sent[0]!.body).toMatchObject({ content: RUN_BROKE_REPLY, metadata: { run_broke: true }, client_message_id: "run:run-1" });
    expect(await saveUsageLimitReply(env, { ...input, body: { error_code: "tenant_suspended" }, status: 403 })).toBe(false);
  });
});
