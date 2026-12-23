import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { disconnectChannelStatements } from "./channel-disconnect.js";

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE channel_links (tenant_id TEXT, space_id TEXT, channel TEXT, enabled INTEGER, extension_instance_id TEXT)");
  db.exec("CREATE TABLE channel_pairings (channel TEXT, external_id TEXT, space_id TEXT, tenant_id TEXT)");
  db.exec("INSERT INTO channel_links VALUES ('t1','s1','telegram',1,NULL), ('t1','s1','slack',1,NULL), ('t1','s1','whatsapp',1,'inst'), ('t2','s2','telegram',1,NULL)");
  db.exec("INSERT INTO channel_pairings VALUES ('telegram','111','s1','t1'), ('whatsapp','222','s1','t1'), ('telegram','333','s2','t2'), ('telegram','900:111','s1','t1')");
  const d1 = { prepare: (sql: string) => ({ bind: (...values: string[]) => ({ run: () => db.prepare(sql).run(...values) }) }) } as unknown as D1Database;
  const disconnect = (channel: string) => { for (const statement of disconnectChannelStatements(d1, "t1", "s1", channel)) void statement.run(); };
  const links = () => db.prepare("SELECT space_id, channel, enabled FROM channel_links ORDER BY space_id, channel").all().map((row) => Object.values(row).join(":"));
  const paired = () => db.prepare("SELECT external_id FROM channel_pairings ORDER BY external_id").all().map((row) => Object.values(row)[0]);
  return { disconnect, links, paired };
}

describe("turning a channel off", () => {
  it("removes the paired account and the link, in that Space only", () => {
    const h = database();
    h.disconnect("telegram");
    expect(h.paired()).toEqual(["222", "333", "900:111"]); // a bot's own Telegram stays connected
    expect(h.links()).toEqual(["s1:slack:1", "s1:whatsapp:1", "s2:telegram:1"]);
  });

  it("only switches off a channel that was never paired, and keeps an installed handler's binding", () => {
    const h = database();
    h.disconnect("slack");
    h.disconnect("whatsapp");
    expect(h.links()).toEqual(["s1:slack:0", "s1:telegram:1", "s1:whatsapp:0", "s2:telegram:1"]);
    expect(h.paired()).toEqual(["111", "333", "900:111"]);
  });
});
