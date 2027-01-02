import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { APPROVAL_EMAIL_DELAY_MS, queueApprovalEmail, sendDueApprovalEmails } from "./approval-email.js";

function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE spaces (id TEXT, tenant_id TEXT, product_id TEXT, status TEXT, created_by TEXT);
    CREATE TABLE space_members (space_id TEXT, tenant_id TEXT, end_user_id TEXT, role TEXT, suspended_at TEXT);
    CREATE TABLE product_end_users (product_space_id TEXT, end_user_id TEXT, email TEXT, email_verified_at TEXT, suspended_at TEXT, deleted_at TEXT)`);
  db.exec(readFileSync(new URL("../../../infra/migrations/0392_approval_emails.sql", import.meta.url), "utf8"));
  for (const space of ["s1", "s2"]) {
    db.prepare("INSERT INTO spaces VALUES (?, 't1', 'product', 'active', 'owner')").run(space);
    db.prepare("INSERT INTO space_members VALUES (?, 't1', 'owner', 'owner', NULL)").run(space);
    db.prepare("INSERT INTO space_members VALUES (?, 't1', 'admin', 'admin', NULL)").run(space);
  }
  db.exec("INSERT INTO product_end_users VALUES ('product','owner','owner@example.test','2027-01-01',NULL,NULL), ('product','admin','admin@example.test','2027-01-01',NULL,NULL)");
  const statement = (sql: string, values: never[] = []) => ({
    bind: (...next: never[]) => statement(sql, next),
    first: async () => db.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...values) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...values).changes) } }),
  });
  const sent: Array<Record<string, string>> = [];
  let status = 200;
  const env = {
    PLATFORM_DB: { prepare: (sql: string) => statement(sql) } as unknown as D1Database, PLATFORM_SECRET: "test-secret", PRODUCT_SHELL_URL: "https://app.example.test/",
    NOTIFICATIONS_WORKER: { fetch: async (request: Request) => { sent.push(await request.json()); return new Response("{}", { status }); } } as unknown as Fetcher,
  };
  return { db, env, sent, answer: (next: number) => { status = next; } };
}
const open = async () => true;
const later = APPROVAL_EMAIL_DELAY_MS + 1;

describe("approval emails for app users", () => {
  it("sends one email to one person for everything still waiting, after the delay, once, with links and no content", async () => {
    const { env, sent } = setup();
    await queueApprovalEmail(env, { tenantId: "t1", spaceId: "s1", approvalId: "a1" }, 0);
    await queueApprovalEmail(env, { tenantId: "t1", spaceId: "s2", approvalId: "a2" }, 0);
    await queueApprovalEmail(env, { tenantId: "t1", spaceId: "s1", approvalId: "answered" }, 0);
    expect(await sendDueApprovalEmails(env, open, APPROVAL_EMAIL_DELAY_MS - 1)).toBe(0);
    expect(await sendDueApprovalEmails(env, async (_space, id) => id !== "answered", later)).toBe(1);
    expect(await sendDueApprovalEmails(env, open, later * 2)).toBe(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ channel: "email", kind: "approval_requested", user_id: "owner", to: "owner@example.test", subject: "Waiting for your OK: 2" });
    expect(sent[0]!["body"]).toContain("https://app.example.test/approvals/a1\nhttps://app.example.test/approvals/a2");
    expect(sent[0]!["body"]).not.toContain("answered");
  });

  it("writes to the named approver only, and to nobody unproven or gone", async () => {
    const { db, env, sent } = setup();
    await queueApprovalEmail(env, { tenantId: "t1", spaceId: "s1", approvalId: "a1", approverUserId: "admin" }, 0);
    await queueApprovalEmail(env, { tenantId: "t1", spaceId: "s1", approvalId: "a2", approverUserId: "builder-not-an-app-user" }, 0);
    await queueApprovalEmail(env, { tenantId: "other", spaceId: "s1", approvalId: "a3" }, 0);
    await sendDueApprovalEmails(env, open, later);
    expect(sent.map((mail) => mail["to"])).toEqual(["admin@example.test"]);
    await queueApprovalEmail(env, { tenantId: "t1", spaceId: "s1", approvalId: "a4" }, 0);
    db.exec("UPDATE space_members SET suspended_at='2027-01-01' WHERE end_user_id='owner'");
    await sendDueApprovalEmails(env, open, later);
    expect(sent).toHaveLength(1);
  });

  it("keeps the request when the sender is down or the state is unknown", async () => {
    const { env, sent, answer } = setup();
    await queueApprovalEmail(env, { tenantId: "t1", spaceId: "s1", approvalId: "a1" }, 0);
    await sendDueApprovalEmails(env, async () => { throw new Error("down"); }, later);
    expect(sent).toHaveLength(0);
    answer(503);
    expect(await sendDueApprovalEmails(env, open, later)).toBe(0);
    answer(200);
    expect(await sendDueApprovalEmails(env, open, later)).toBe(1);
  });
});
