import { describe, expect, it } from "vitest";
import { signUnsubscribeToken } from "@naelao/webhooks";
import { createFakeD1 } from "../../../../tests/stubs/d1-sqlite.js";
import { handleUnsubscribe } from "./unsubscribe.js";

// D18.M2.4 (T0-10): the link stops exactly the digest it was made for, and only on POST.
describe("one-click unsubscribe", () => {
  it("turns off that Space's digest and nothing else", async () => {
    const d1 = createFakeD1(["CREATE TABLE spaces (id TEXT PRIMARY KEY, tenant_id TEXT, config_json TEXT)"]);
    const config = JSON.stringify({ productConfig: { name: "x", notificationsConfig: { dailyDigestEnabled: true } } });
    for (const id of ["a", "b"]) d1.db.prepare("INSERT INTO spaces VALUES (?, 't', ?)").run(id, config);
    const db = d1 as unknown as D1Database;
    const token = await signUnsubscribeToken("k", { tenantId: "t", userId: "space:a", kind: "daily_digest" });
    const enabled = (id: string) => (JSON.parse((d1.db.prepare("SELECT config_json FROM spaces WHERE id = ?").get(id) as { config_json: string }).config_json) as
      { productConfig: { name: string; notificationsConfig: { dailyDigestEnabled: boolean } } }).productConfig;
    expect((await handleUnsubscribe(db, "k", "GET", token)).status).toBe(200);
    expect(enabled("a").notificationsConfig.dailyDigestEnabled).toBe(true);
    expect((await handleUnsubscribe(db, "other", "POST", token)).status).toBe(400);
    expect((await handleUnsubscribe(db, "k", "POST", token)).status).toBe(200);
    expect(enabled("a")).toEqual({ name: "x", notificationsConfig: { dailyDigestEnabled: false } });
    expect(enabled("b").notificationsConfig.dailyDigestEnabled).toBe(true);
  });

  it("stops one member's digest email and leaves the in-app digest on", async () => {
    const d1 = createFakeD1(["CREATE TABLE notification_preferences (space_id TEXT, user_id TEXT, tenant_id TEXT, digest_enabled INTEGER, digest_channel TEXT)"]);
    for (const user of ["u1", "u2"]) d1.db.prepare("INSERT INTO notification_preferences VALUES ('a', ?, 't', 1, 'email')").run(user);
    const token = await signUnsubscribeToken("k", { tenantId: "t", userId: "member:a:u1", kind: "daily_digest" });
    expect((await handleUnsubscribe(d1 as unknown as D1Database, "k", "POST", token)).status).toBe(200);
    expect(d1.db.prepare("SELECT user_id, digest_enabled, digest_channel FROM notification_preferences ORDER BY user_id").all()).toEqual([
      { user_id: "u1", digest_enabled: 1, digest_channel: "in_app" },
      { user_id: "u2", digest_enabled: 1, digest_channel: "email" },
    ]);
  });
});
