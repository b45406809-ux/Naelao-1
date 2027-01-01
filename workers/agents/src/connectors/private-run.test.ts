import { describe, expect, it } from "vitest";
import { isPrivateChatOf, scheduledAccountAccess } from "./private-run.js";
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

describe("what a schedule and its helpers may reach", () => {
  /** ana made the schedule; ben is the other member when there is one. */
  const env = (at: { left?: boolean; others?: boolean; rows?: unknown[]; rewritten?: boolean }) => ({
    PLATFORM_SECRET: "secret", SPACES_WORKER: worker(at.rows ?? []),
    PLATFORM_DB: { prepare: (sql: string) => ({ bind: () => ({ first: async () =>
      sql.includes("FROM scheduled_job_revisions") ? { author_user_id: "ben", decided_by: "ben" }
        : sql.includes("FROM scheduled_jobs") ? { created_by_user_id: "ana", active_revision_id: at.rewritten ? "r2" : null }
        : sql.includes("FROM audit_log") ? (at.left ? { 1: 1 } : null)
        : sql.includes("end_user_id != ?") ? (at.others ? { 1: 1 } : null)
        : null, all: async () => ({ results: [{ name: "gmail" }] }) }) }) } as unknown as D1Database,
  });
  const ask = (at: Parameters<typeof env>[0]) => scheduledAccountAccess(env(at), { tenantId: "t", spaceId: "s", jobId: "job-1", chatSessionId: "chat" });

  it("stops once the creator has left or is suspended", async () => {
    expect(await ask({ left: true })).toEqual({ refused: "creator_left_space" });
  });
  it("uses the creator's accounts in a Space of one", async () => {
    expect(await ask({ rows: [{ thread_tier: "tier_2_task" }] })).toEqual({ accountUser: "ana", withheld: [] });
  });
  it("uses no personal account where other members could read the chat", async () => {
    expect(await ask({ others: true, rows: [{ thread_tier: "tier_2_task" }] })).toEqual({ accountUser: "", withheld: ["gmail"] });
    expect(await ask({ others: true, rows: [] })).toEqual({ accountUser: "", withheld: ["gmail"] });
    expect(await ask({ others: true, rows: [own] })).toEqual({ accountUser: "ana", withheld: [] });
  });
  it("never uses another member's account, even after they rewrote the instruction", async () => {
    expect(await ask({ rewritten: true })).toEqual({ accountUser: "", withheld: [] });
  });
});
