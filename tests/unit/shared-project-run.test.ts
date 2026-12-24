// P24.07: a turn in a shared Project chat runs only for the exact session and bot Spaces authorizes.
import { describe, expect, it } from "vitest";
import { NaelaoAgentDO } from "../../workers/agents/src/do/NaelaoAgentDO.js";
import { writeAgentConfig } from "../../workers/agents/src/script-engine/agent-config.js";
import { createDOSqlStorage } from "./helpers/sqlite-do-shim.js";

const granted = { session_id: "sess-1", preset: "read_only", target: null,
  performer: { acting_bot_id: "bot1", agent_id: "naelao-agent", bot_owner_id: "bob", name: "Bit" } };

async function run(authority: unknown, extra: Record<string, unknown> = {}) {
  const asked: Array<Record<string, unknown>> = [];
  const spaces = { async fetch(request: Request) {
    if (new URL(request.url).pathname.endsWith("/run-authority")) {
      asked.push(await request.json() as Record<string, unknown>);
      return authority ? Response.json(authority) : Response.json({ error_code: "not_found" }, { status: 404 });
    }
    return Response.json({});
  } } as unknown as Fetcher;
  const env = { PLATFORM_SECRET: "test", SPACES_WORKER: spaces,
    SCRIPTS_R2: { get: async () => null, put: async () => ({}), head: async () => null, list: async () => ({ objects: [], truncated: false }), delete: async () => undefined } as unknown as R2Bucket };
  const agent = new NaelaoAgentDO({ storage: { sql: createDOSqlStorage(), async setAlarm() {}, async deleteAlarm() {} } } as never, env as never);
  await writeAgentConfig(env.SCRIPTS_R2, "space1", "naelao-agent", { agentsMd: "# Agent", systemPrompt: "You are an assistant.",
    scripts: { prebuilt: ["r2-workspace"], agent_scripts: "auto", startup_observe: "observe_filesystem" }, skills: { skills: [] } });
  const response = await agent.fetch(new Request("http://agent-do/script/run", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ goal: "hello", spaceId: "space1", agentId: "naelao-agent", tenantId: "tenant1", userId: "alex", projectId: "bot1",
      sessionId: "sess-1", sharedProject: { project_id: "shp", thread_id: "th" }, apiKey: "", ...extra }) }));
  return { status: response.status, error: (await response.json() as { error_code?: string }).error_code, asked };
}

describe("shared Project run authority", () => {
  it.each([
    ["the person is not a member", null, {}],
    ["the chat is another session", { ...granted, session_id: "sess-2" }, {}],
    ["Spaces chose another bot", { ...granted, performer: { ...granted.performer, acting_bot_id: "bot2" } }, {}],
    ["the bot's agent differs", { ...granted, performer: { ...granted.performer, agent_id: "other" } }, {}],
    ["it is a delegated worker", granted, { context: { sub_agent_id: "w1" } }],
  ])("refuses when %s", async (_name, authority, extra) => {
    expect(await run(authority, extra)).toMatchObject({ status: 403, error: "shared_project_authority_unavailable" });
  });

  it("asks Spaces about the acting person, bot and thread, and admits an exact match", async () => {
    const result = await run(granted);
    expect(result.asked[0]).toEqual({ actor_user_id: "alex", bot_id: "bot1", thread_id: "th" });
    expect(result.error).not.toBe("shared_project_authority_unavailable");
  });
});
