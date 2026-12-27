// D09.8.10 — T0-49..T0-52: what a schedule's active revision adds to its grants.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../stubs/d1-sqlite.js";
import { scheduledJobLimitChecker } from "../../workers/agents/src/scheduled-job-limits.js";
import { scheduledContactHash } from "../../packages/security/src/scheduled-contact.js";
import { scheduledJobRunStartDecision } from "../../workers/agents/src/scheduled-job-consumer.js";

const migration = readFileSync(join(__dirname, "../../infra/migrations/0363_scheduled_job_outbound_counts.sql"), "utf8");

function database(rules: string | null) {
  const fake = createFakeD1([
    `CREATE TABLE scheduled_jobs (id TEXT PRIMARY KEY, tenant_id TEXT, active_revision_id TEXT)`,
    `CREATE TABLE scheduled_job_revisions (id TEXT PRIMARY KEY, job_id TEXT, rules_json TEXT)`,
    `CREATE TABLE scheduled_job_runs (job_id TEXT, fired_at INTEGER, outcome_status TEXT)`,
  ]);
  fake.db.exec(migration);
  fake.db.prepare("INSERT INTO scheduled_jobs VALUES ('j','t',?)").run(rules === null ? null : "r");
  if (rules !== null) fake.db.prepare("INSERT INTO scheduled_job_revisions VALUES ('r','j',?)").run(rules);
  return { raw: fake.db, db: fake as unknown as D1Database };
}
const check = (db: D1Database) => scheduledJobLimitChecker({ db, jobId: "j", spaceId: "s", tenantId: "t", now: () => Date.UTC(2027, 0, 1) });
const rules = (value: object) => JSON.stringify(value);
const email = (perRun: number, perDay: number, extra: object = {}) =>
  rules({ outbound: { channels: ["email"], max_messages_per_run: perRun, max_messages_per_day: perDay, ...extra } });

describe("scheduled run limits", () => {
  it("adds nothing without a revision or without limits in it", async () => {
    for (const stored of [null, rules({})]) expect(await check(database(stored).db)("mail.send")).toEqual({ allow: true });
  });

  it("refuses a blocked action, and everything when the revision cannot be read", async () => {
    expect(await check(database(rules({ denied_actions: ["mail.send"] })).db)("mail.send")).toEqual({ allow: false, reason: "action_denied" });
    for (const bad of ["not json", rules({ surprise: 1 })]) {
      expect(await check(database(bad).db)("repo.read")).toEqual({ allow: false, reason: "rules_unreadable" });
    }
  });

  // T0-50
  it("refuses the fourth message of a run capped at three, and counts the day across runs", async () => {
    const { db } = database(email(3, 4));
    const first = check(db);
    for (let i = 0; i < 3; i++) expect(await first("mail.send")).toEqual({ allow: true });
    expect(await first("agentmail.reply")).toEqual({ allow: false, reason: "outbound_run_cap" });
    const second = check(db);
    expect(await second("mail.send")).toEqual({ allow: true });
    expect(await second("mail.send")).toEqual({ allow: false, reason: "outbound_day_cap" });
  });

  // T0-48 for messages: parallel workers cannot take more than the day holds.
  it("gives parallel sends no more than the cap", async () => {
    const send = check(database(email(10, 2)).db);
    const results = await Promise.all(Array.from({ length: 6 }, () => send("mail.send")));
    expect(results.filter((r) => r.allow).length).toBe(2);
  });

  it("refuses an unnamed channel, and a send it cannot check against an allowlist", async () => {
    expect(await check(database(email(1, 1)).db)("phone.send")).toEqual({ allow: false, reason: "outbound_channel_denied" });
    const listed = email(1, 1, { recipient_allowlist: ["a".repeat(64)] });
    const result = await check(database(listed).db)("mail.send");
    expect(result.allow).toBe(false);
  });

  // T0-52
  it("stops starting runs at the revision's daily cap, not counting skips", async () => {
    const { db, raw } = database(rules({ max_runs_per_day: 24 }));
    const now = Date.UTC(2027, 0, 1, 12);
    const add = raw.prepare("INSERT INTO scheduled_job_runs VALUES ('j', ?, ?)");
    for (let i = 0; i < 23; i++) add.run(now - i, "completed");
    for (let i = 0; i < 9; i++) add.run(now - i, "skipped");
    const row = { id: "j", tenant_id: "t", max_run_credits: 0 };
    expect(await scheduledJobRunStartDecision(db, row, now)).toEqual({ allow: true });
    add.run(now, "failed");
    expect(await scheduledJobRunStartDecision(db, row, now)).toEqual({ allow: false, reason: "runs_per_day_exhausted" });
  });
});

// T0-51: the allowlist matches the address, however it is written, and nothing else.
describe("scheduled run recipient list", () => {
  const listed = async (...addresses: string[]) => {
    const hashes = await Promise.all(addresses.map(async (a) => (await scheduledContactHash(a))!));
    return check(database(email(10, 10, { recipient_allowlist: hashes })).db);
  };
  const no = { allow: false, reason: "recipient_not_allowed" };

  it("normalizes email case and phone format", async () => {
    expect(await scheduledContactHash("Ann <Ann@Example.com>")).toBe(await scheduledContactHash("ann@example.com"));
    expect(await scheduledContactHash("0033 6 12 34 56 78")).toBe(await scheduledContactHash("+33 (6) 12-34-56-78"));
    expect(await scheduledContactHash("not an address")).toBeNull();
  });

  it("allows only listed addresses, including copies", async () => {
    const gate = await listed("ann@example.com");
    expect(await gate("agentmail.send", { to: "ANN@example.com" })).toEqual({ allow: true });
    expect(await gate("agentmail.send", { to: ["ann@example.com"], bcc: "eve@example.com" })).toEqual(no);
    expect(await gate("agentmail.send", {})).toEqual(no);
    expect(await gate("agentmail.send", { to: "ann@example.com, eve@example.com" })).toEqual(no);
    expect(await gate("mail.send", { id: "draft" })).toEqual(no);
    expect(await gate("agentmail.reply", { messageId: "m" })).toEqual(no);
  });

  it("reads a call's number from the tenant's own saved draft", async () => {
    const built = database(rules({ outbound: { channels: ["phone"], max_messages_per_run: 5, max_messages_per_day: 5,
      recipient_allowlist: [await scheduledContactHash("0033612345678")] } }));
    built.raw.exec(`CREATE TABLE assistant_communication_identities (id TEXT, tenant_id TEXT);
      CREATE TABLE assistant_phone_bindings (id TEXT, identity_id TEXT);
      CREATE TABLE assistant_phone_actions (id TEXT, binding_id TEXT, recipient TEXT);
      INSERT INTO assistant_communication_identities VALUES ('i','t'),('o','other');
      INSERT INTO assistant_phone_bindings VALUES ('b','i'),('ob','o');
      INSERT INTO assistant_phone_actions VALUES ('mine','b','+33612345678'),('theirs','ob','+33612345678')`);
    const gate = check(built.db);
    expect(await gate("phone.send", { id: "mine" })).toEqual({ allow: true });
    expect(await gate("phone.send", { id: "theirs" })).toEqual(no);
  });
});
