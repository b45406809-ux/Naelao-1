import { describe, expect, it } from "vitest";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

const shared = (rows: unknown[], userId?: string): Promise<boolean> => (NaelaoAgentDO.prototype as unknown as {
  isSharedChatSession(space: string, session: string, tenant: string, user?: string): Promise<boolean>;
}).isSharedChatSession.call({
  env: { PLATFORM_SECRET: "secret", SPACES_WORKER: { fetch: async () => Response.json({ data: rows }) } },
  internalHeaders: async () => ({ "x-naelao-tenant-id": "t" }),
}, "s", "session", "t", userId);

const own = { thread_tier: "tier_4_scratchpad", created_by: "u1" };

describe("which chats other people can read", () => {
  it("is not a person's own private chat, listed to them", async () => {
    expect(await shared([own], "u1")).toBe(false);
    expect(await shared([], "u1")).toBe(false);
  });
  it.each([
    ["a team room", { thread_tier: "tier_1_team" }],
    ["someone else's chat", { ...own, created_by: "u2" }],
    ["a bot group", { ...own, group_host_bot_id: "b1" }],
    ["a project group", { ...own, group_project_ids: ["p1", "p2"] }],
    ["a customer chat", { ...own, chat_kind: "customer" }],
  ])("is %s", async (_label, row) => {
    expect(await shared([row], "u1")).toBe(true);
  });
  it("is anything listed with nobody signed in", async () => {
    expect(await shared([own])).toBe(true);
  });
});
