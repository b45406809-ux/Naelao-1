// D12.M5.2: Meta's delivery reports move a sent message forward and never back.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { recordWhatsAppStatuses, twilioStatuses, whatsAppStatuses } from "./whatsapp-statuses.js";

const report = (status: string) => ({ entry: [{ changes: [{ value: { statuses: [{ id: "wamid.HBg=", status }] } }] }] });

describe("WhatsApp delivery statuses", () => {
  it("records delivered and read, ignores a later 'delivered', and keeps other tenants out", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE notification_delivery_attempts (tenant_id TEXT, channel TEXT, provider_receipt_id TEXT)");
    const migration = readFileSync(new URL("../../../../infra/migrations/0367_delivery_status.sql", import.meta.url), "utf8");
    db.exec(migration);
    db.exec("INSERT INTO notification_delivery_attempts VALUES ('t1','whatsapp','wamid.HBg=',NULL,NULL), ('t2','whatsapp','wamid.HBg=',NULL,NULL)");
    const d1 = { prepare: (sql: string) => ({ bind: (...values: Array<string | number>) => ({ run: async () => { db.prepare(sql).run(...values); } }) }) } as unknown as D1Database;
    for (const status of ["delivered", "read", "delivered"]) await recordWhatsAppStatuses(d1, "t1", whatsAppStatuses(report(status)));
    expect(db.prepare("SELECT tenant_id, delivery_status FROM notification_delivery_attempts ORDER BY tenant_id").all())
      .toEqual([{ tenant_id: "t1", delivery_status: "read" }, { tenant_id: "t2", delivery_status: null }]);
    expect(whatsAppStatuses({ entry: "nonsense" })).toEqual([]);
  });

  it("reads Twilio's callback and, on the shared number, updates only organisations that use WhatsApp", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE notification_delivery_attempts (tenant_id TEXT, channel TEXT, provider_receipt_id TEXT); CREATE TABLE channel_links (tenant_id TEXT, channel TEXT)");
    db.exec(readFileSync(new URL("../../../../infra/migrations/0367_delivery_status.sql", import.meta.url), "utf8"));
    db.exec("INSERT INTO notification_delivery_attempts VALUES ('t1','whatsapp','SM1',NULL,NULL), ('t2','whatsapp','SM1',NULL,NULL); INSERT INTO channel_links VALUES ('t1','whatsapp'), ('t2','slack')");
    const d1 = { prepare: (sql: string) => ({ bind: (...values: Array<string | number>) => ({ run: async () => { db.prepare(sql).run(...values); } }) }) } as unknown as D1Database;
    await recordWhatsAppStatuses(d1, null, twilioStatuses({ MessageSid: "SM1", MessageStatus: "undelivered", To: "whatsapp:+1", From: "whatsapp:+2" }));
    expect(db.prepare("SELECT tenant_id, delivery_status FROM notification_delivery_attempts ORDER BY tenant_id").all())
      .toEqual([{ tenant_id: "t1", delivery_status: "failed" }, { tenant_id: "t2", delivery_status: null }]);
    // A person's message is not a report, whatever it claims.
    expect(twilioStatuses({ MessageSid: "SM1", MessageStatus: "read", Body: "hello" })).toEqual([]);
    expect(twilioStatuses({ MessageSid: "SM1", MessageStatus: "queued" })).toEqual([]);
  });
});
