import { describe, expect, it } from "vitest";
import { isPrivateChatOf } from "./private-run.js";
import { NaelaoAgentDO } from "../do/NaelaoAgentDO.js";

const worker = (rows: unknown[]) => ({ fetch: async () => Response.json({ data: rows }) });
const forAccounts = (rows: unknown[], userId: string) => isPrivateChatOf(
  { PLATFORM_SECRET: "secret", SPACES_WORKER: worker(rows) }, { tenantId: "t", spaceId: "s", sessionId: "session", userId });
const forApprovals = async (rows: unknown[], userId: string) => !await (NaelaoAgentDO.prototype as unknown as {
  isSharedChatSession(space: string, session: string, tenant: string, user?: string): Promise<boolean>;
}).isSharedChatSession.call({ env: { PLATFORM_SECRET: "secret", SPACES_WORKER: worker(rows) }, internalHeaders: async () => ({ "x-naelao-tenant-id": "t" }) }, "s", "session", "t", userId);

const own = { thread_tier: "tier_4_scratchpad", created_by: "ana" };

describe("accounts and approvals agree on which chats only one person can see", () => {
  it.each([
    ["their own private chat", [own], true],
    ["a session with no thread", [], true],
    ["a team room", [{ thread_tier: "tier_1_team", created_by: "ana" }], false],
    ["another person's chat", [{ ...own, created_by: "ben" }], false],
    ["a bot group", [{ ...own, group_host_bot_id: "bot" }], false],
    ["a project group", [{ ...own, group_project_ids: '["p"]' }], false],
    ["a customer chat", [{ ...own, chat_kind: "customer" }], false],
  ])("%s", async (_label, rows, expected) => {
    expect(await forAccounts(rows, "ana")).toBe(expected);
    expect(await forApprovals(rows, "ana")).toBe(expected);
  });
});
