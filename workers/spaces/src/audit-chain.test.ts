// P30.06: altering or removing one audit row in a test copy is detected.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import { checkAuditChain, checkpointAuditDay, type AuditChainEnv } from "./audit-chain.js";

const migration = (name: string) => readFileSync(join(__dirname, "../../../infra/migrations", name), "utf8");

function bucket() {
  const stored = new Map<string, string>();
  return { stored, r2: {
    head: async (key: string) => (stored.has(key) ? {} : null),
    get: async (key: string) => (stored.has(key) ? { json: async () => JSON.parse(stored.get(key)!) } : null),
    put: async (key: string, value: string) => { stored.set(key, value); },
    list: async ({ prefix }: { prefix: string }) => ({ truncated: false, objects: [...stored.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })) }),
  } as unknown as R2Bucket };
}

function setup() {
  const fake = createFakeD1([migration("0005_audit.sql"), migration("0355_audit_log_writer_columns.sql"), migration("0383_audit_log_append_only.sql")]);
  const add = (id: string, at: string, space = "s1") => fake.db.prepare(`INSERT INTO audit_log (id,tenant_id,actor_id,actor_type,event_type,resource_type,resource_id,event_data,created_at)
    VALUES (?, 't1', 'u1', 'user', 'member_added', 'member', 'm', ?, ?)`).run(id, JSON.stringify({ space_id: space }), at);
  add("a", "2026-12-20 10:00:00"); add("b", "2026-12-20T11:00:00.000Z"); add("c", "2026-12-21 10:00:00"); add("other", "2026-12-20 10:00:00", "s2");
  const env = { PLATFORM_DB: fake as unknown as D1Database, AUDIT_CHAIN_R2: bucket().r2 } as AuditChainEnv;
  // What someone with direct database access could do: drop the guard, then change rows.
  const tamper = (sql: string) => { fake.db.exec("DROP TRIGGER audit_log_no_update; DROP TRIGGER audit_log_no_delete;"); fake.db.exec(sql); };
  return { fake, env, tamper, add };
}

const record = async (env: AuditChainEnv) => { await checkpointAuditDay(env, "2026-12-20"); await checkpointAuditDay(env, "2026-12-21"); };

describe("audit entries are hard to change", () => {
  it("refuses an edit, and a delete unless retention holds the gate open", () => {
    const { fake } = setup();
    expect(() => fake.db.exec("UPDATE audit_log SET actor_id = 'x' WHERE id = 'a'")).toThrow("audit_log_is_append_only");
    expect(() => fake.db.exec("DELETE FROM audit_log WHERE id = 'a'")).toThrow("audit_log_is_append_only");
    fake.db.exec("INSERT INTO audit_retention_gate VALUES (1); DELETE FROM audit_log WHERE id = 'a'; DELETE FROM audit_retention_gate");
    expect(() => fake.db.exec("DELETE FROM audit_log WHERE id = 'b'")).toThrow("audit_log_is_append_only");
  });

  it("finds nothing wrong with an untouched log", async () => {
    const { env } = setup();
    await record(env);
    expect(await checkAuditChain(env, "t1", "s1")).toEqual({ checked: 2, brokenDay: null });
  });

  it.each([
    ["an altered entry", "UPDATE audit_log SET actor_id = 'someone' WHERE id = 'b'"],
    ["a removed entry", "DELETE FROM audit_log WHERE id = 'a'"],
    ["a slipped-in entry", "INSERT INTO audit_log (id,tenant_id,actor_id,actor_type,event_type,resource_type,resource_id,event_data,created_at) VALUES ('z','t1','u','user','x','y','z','{\"space_id\":\"s1\"}','2026-12-20 12:00:00')"],
  ])("detects %s", async (_name, sql) => {
    const { env, tamper } = setup();
    await record(env);
    tamper(sql);
    expect(await checkAuditChain(env, "t1", "s1")).toEqual({ checked: 0, brokenDay: "2026-12-20" });
    expect((await checkAuditChain(env, "t1", "s2")).brokenDay).toBeNull();
  });
});
