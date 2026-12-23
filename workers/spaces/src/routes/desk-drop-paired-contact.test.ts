import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { pairedAdminContact, pairedAdminContacts } from "./desk-drop.js";

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE channel_pairings (channel TEXT, external_id TEXT, space_id TEXT, tenant_id TEXT, paired_by TEXT, project_id TEXT)");
  db.exec("CREATE TABLE channel_links (space_id TEXT, tenant_id TEXT, channel TEXT, enabled INTEGER)");
  db.exec("CREATE TABLE bot_telegram_connections (bot_id TEXT, space_id TEXT, tenant_id TEXT)");
  db.exec("INSERT INTO channel_links VALUES ('s1','t1','telegram',1)");
  db.exec("INSERT INTO channel_pairings VALUES ('telegram','111','s1','t1','owner-1',NULL), ('telegram','222','s1','t1','member-1',NULL)");
  return { raw: db, prepare: (sql: string) => ({ bind: (...values: string[]) => ({
    first: async () => db.prepare(sql).get(...values) ?? null, all: async () => ({ results: db.prepare(sql).all(...values) }) }) }) } as unknown as D1Database & { raw: DatabaseSync };
}
const roles: Record<string, string> = { "owner-1": "owner", "member-1": "member" };
const roleOf = async (id: string) => roles[id] ?? null;

describe("a phone paired through an admin's link", () => {
  it("is that admin's verified contact in that Space and tenant only", async () => {
    const db = database();
    expect(await pairedAdminContact(db, roleOf, "s1", "t1", "telegram", "111")).toBe("owner-1");
    for (const [space, tenant, channel, contact] of [["s2", "t1", "telegram", "111"], ["s1", "t2", "telegram", "111"], ["s1", "t1", "whatsapp", "111"], ["s1", "t1", "telegram", "999"]])
      expect(await pairedAdminContact(db, roleOf, space!, tenant!, channel!, contact!)).toBeNull();
  });

  it("lists only the owners and admins as people the bot can reach", async () => {
    const db = database();
    expect(await pairedAdminContacts(db, roleOf, "s1", "t1")).toEqual([{ user_id: "owner-1", channel: "telegram", contact_id: "111", project_id: null }]);
    expect(await pairedAdminContacts(db, roleOf, "s1", "t2")).toEqual([]);
  });

  it("stops counting when the channel is turned off", async () => {
    const db = database();
    db.raw.exec("UPDATE channel_links SET enabled = 0");
    expect(await pairedAdminContact(db, roleOf, "s1", "t1", "telegram", "111")).toBeNull();
  });

  it("counts a chat with one bot's own Telegram while that bot stays connected, with no Space channel needed", async () => {
    const db = database();
    db.raw.exec("UPDATE channel_links SET enabled = 0");
    db.raw.exec("INSERT INTO bot_telegram_connections VALUES ('900','s1','t1')");
    db.raw.exec("INSERT INTO channel_pairings VALUES ('telegram','900:111','s1','t1','owner-1','p1')");
    expect(await pairedAdminContacts(db, roleOf, "s1", "t1")).toEqual([{ user_id: "owner-1", channel: "telegram", contact_id: "900:111", project_id: "p1" }]);
    db.raw.exec("DELETE FROM bot_telegram_connections");
    expect(await pairedAdminContact(db, roleOf, "s1", "t1", "telegram", "900:111")).toBeNull();
  });

  it("stops counting when the person is no longer an owner or admin", async () => {
    const db = database();
    expect(await pairedAdminContact(db, roleOf, "s1", "t1", "telegram", "222")).toBeNull();
    expect(await pairedAdminContact(db, async () => null, "s1", "t1", "telegram", "111")).toBeNull();
  });
});
