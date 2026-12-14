import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { NEMAIL_ERASURE_TABLES } from "./erasure.js";
import { SECRET, call, fixture, type Fixture } from "./test-helpers.js";

function seedOrgMail(f: Fixture, tenantId: string, orgId: string, messages = 1): void {
  f.db.prepare("INSERT OR IGNORE INTO orgs(id) VALUES(?)").run(orgId);
  const run = (sql: string, ...values: unknown[]) => f.db.prepare(sql).run(...(values as never[]));
  run("INSERT INTO nemail_tenants(id,org_id,name) VALUES(?,?,?)", tenantId, orgId, "Acme");
  run("INSERT INTO nemail_api_keys(id,nemail_tenant_id,key_hash,key_prefix,scopes_json) VALUES(?,?,?,?,?)", `k-${tenantId}`, tenantId, `hash-${tenantId}`, "nem_abcd", "[]");
  run("INSERT INTO nemail_domains(id,nemail_tenant_id,domain) VALUES(?,?,?)", `d-${tenantId}`, tenantId, `${tenantId}.mail.naelao.test`);
  run("INSERT INTO nemail_inboxes(id,nemail_tenant_id,domain,local_part,address) VALUES(?,?,?,?,?)", `i-${tenantId}`, tenantId, "mail.naelao.test", tenantId, `${tenantId}@mail.naelao.test`);
  run("INSERT INTO nemail_addresses(id,nemail_tenant_id,inbox_id,address) VALUES(?,?,?,?)", `a-${tenantId}`, tenantId, `i-${tenantId}`, `${tenantId}@mail.naelao.test`);
  run("INSERT INTO nemail_threads(id,nemail_tenant_id,inbox_id) VALUES(?,?,?)", `t-${tenantId}`, tenantId, `i-${tenantId}`);
  for (let index = 0; index < messages; index++) {
    const id = `m-${tenantId}-${index}`;
    run("INSERT INTO nemail_messages(id,nemail_tenant_id,inbox_id,thread_id,direction,raw_r2_key,subject,text_body) VALUES(?,?,?,?,?,?,?,?)",
      id, tenantId, `i-${tenantId}`, `t-${tenantId}`, "inbound", `raw/${id}.eml`, "Private subject", "Private body");
    run("INSERT INTO nemail_attachments(id,nemail_tenant_id,message_id,r2_key) VALUES(?,?,?,?)", `att-${id}`, tenantId, id, `att/${id}.bin`);
    run("INSERT INTO nemail_usage(id,nemail_tenant_id,message_id,meter,outcome,period) VALUES(?,?,?,?,?,?)", `u-${id}`, tenantId, id, "outbound", "sent", "2026-12");
  }
  const message = `m-${tenantId}-0`;
  run("INSERT INTO nemail_deliveries(id,nemail_tenant_id,inbox_id,message_id,recipient) VALUES(?,?,?,?,?)", `del-${tenantId}`, tenantId, `i-${tenantId}`, message, "someone@example.test");
  run("INSERT INTO nemail_drafts(id,nemail_tenant_id,inbox_id,subject) VALUES(?,?,?,?)", `dr-${tenantId}`, tenantId, `i-${tenantId}`, "Draft");
  run("INSERT INTO nemail_webhooks(id,nemail_tenant_id,url,event_types_json) VALUES(?,?,?,?)", `w-${tenantId}`, tenantId, "https://hooks.example.test/x", "[]");
  run("INSERT INTO nemail_events(id,nemail_tenant_id,event_type,inbox_id,message_id,thread_id,delivery_id) VALUES(?,?,?,?,?,?,?)", `e-${tenantId}`, tenantId, "email.message.received", `i-${tenantId}`, message, `t-${tenantId}`, `del-${tenantId}`);
  run("INSERT INTO nemail_webhook_deliveries(id,nemail_tenant_id,webhook_id,event_id,next_attempt_at) VALUES(?,?,?,?,?)", `wd-${tenantId}`, tenantId, `w-${tenantId}`, `e-${tenantId}`, "now");
  run("INSERT INTO nemail_webhook_attempts(id,nemail_tenant_id,delivery_id,attempt_no,attempted_at) VALUES(?,?,?,?,?)", `wa-${tenantId}`, tenantId, `wd-${tenantId}`, 1, "now");
  run("INSERT INTO nemail_suppressions(id,nemail_tenant_id,address,reason) VALUES(?,?,?,?)", `s-${tenantId}`, tenantId, "bounce@example.test", "hard_bounce");
  run("INSERT INTO nemail_idempotency(nemail_tenant_id,idem_key,operation,request_hash,status,expires_at) VALUES(?,?,?,?,?,?)", tenantId, "k1", "send", "h", "completed", "2099-01-01");
}

const count = (f: Fixture, table: string, tenantId: string) =>
  (f.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${table === "nemail_tenants" ? "id" : "nemail_tenant_id"}=?`).get(tenantId) as { n: number }).n;

async function erase(f: Fixture, orgId: string) {
  const token = await mintInternalToken(SECRET, orgId);
  return call(f, "POST", "/internal/v1/erasure/org", undefined, {}, { "x-naelao-tenant-id": orgId, "x-naelao-internal-token": token });
}

describe("Naelao Email organization erasure (D-064)", () => {
  it("deletes R2 objects before rows, then every nemail row of the org, and leaves other orgs alone", async () => {
    const f = fixture({ NAELAO_EMAIL_ENABLED: "false" });
    seedOrgMail(f, "nt-a", "org-a", 3);
    seedOrgMail(f, "nt-b", "org-b");
    const bucket = f.env.NEMAIL_R2 as unknown as { put(key: string, value: unknown): Promise<void>; has(key: string): boolean };
    for (const tenant of ["nt-a", "nt-b"]) {
      for (const row of f.db.prepare("SELECT raw_r2_key FROM nemail_messages WHERE nemail_tenant_id=?").all(tenant) as Array<{ raw_r2_key: string }>) await bucket.put(row.raw_r2_key, "raw");
      for (const row of f.db.prepare("SELECT r2_key FROM nemail_attachments WHERE nemail_tenant_id=?").all(tenant) as Array<{ r2_key: string }>) await bucket.put(row.r2_key, "bin");
    }
    let rounds = 0;
    for (;;) {
      const response = await erase(f, "org-a");
      expect(response.status).toBe(200);
      const { data } = await response.json() as { data: { complete: boolean } };
      rounds++;
      if (data.complete) break;
      expect(rounds).toBeLessThan(10);
    }
    for (const table of [...NEMAIL_ERASURE_TABLES, "nemail_tenants"]) expect([table, count(f, table, "nt-a")]).toEqual([table, 0]);
    for (const index of [0, 1, 2]) {
      expect(bucket.has(`raw/m-nt-a-${index}.eml`)).toBe(false);
      expect(bucket.has(`att/m-nt-a-${index}.bin`)).toBe(false);
    }
    expect(count(f, "nemail_messages", "nt-b")).toBe(1);
    expect(bucket.has("raw/m-nt-b-0.eml")).toBe(true);
    // Idempotent: a repeat call after completion finds nothing and reports complete.
    expect(await (await erase(f, "org-a")).json()).toEqual({ data: { tenants: 0, objectsDeleted: 0, complete: true } });
  });

  it("refuses a token minted for another org and keeps rows when storage is missing", async () => {
    const f = fixture();
    seedOrgMail(f, "nt-a", "org-a");
    const forged = await call(f, "POST", "/internal/v1/erasure/org", undefined, {}, { "x-naelao-tenant-id": "org-a", "x-naelao-internal-token": await mintInternalToken(SECRET, "org-b") });
    expect(forged.status).toBe(403);
    const noBucket = fixture({ NEMAIL_R2: undefined });
    seedOrgMail(noBucket, "nt-a", "org-a");
    const response = await erase(noBucket, "org-a");
    expect(response.status).toBe(503);
    expect(count(noBucket, "nemail_attachments", "nt-a")).toBe(1);
    expect(count(noBucket, "nemail_tenants", "nt-a")).toBe(1);
  });
});
