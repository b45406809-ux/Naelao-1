import { describe, expect, it } from "vitest";
import { NOTIFICATION_CATALOGUE } from "../../notifications/src/catalogue.js";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import { readFileSync } from "node:fs";
import { memberIds, noticesForViewer, OWNER_ONLY_KINDS } from "./notification-privacy.js";

const members = new Set(["owner", "admin"]);
const row = (extra: Record<string, unknown>) => ({ kind: "approval_requested", title: "Approval needed: send the chat line 'my PIN is 1234'", body: "my PIN is 1234",
  recipient_user_id: null, bot_name: "Iva", bot_creator: "owner", ...extra });

describe("notices about another member's bot", () => {
  it("gives an admin the bot and the kind of thing, without the owner's words", () => {
    const [seen] = noticesForViewer([row({})], "admin", members);
    expect(seen).toMatchObject({ title: "Iva has a pending approval", body: "" });
    expect(JSON.stringify(seen)).not.toContain("1234");
  });

  it("leaves out notices meant for the bot's owner alone", () => {
    expect(noticesForViewer([row({ kind: "run_failed" })], "admin", members)).toEqual([]);
  });

  it("changes nothing for the owner, for a notice addressed to the viewer, or for a bot no member made", () => {
    for (const [viewer, extra] of [["owner", {}], ["admin", { recipient_user_id: "admin" }], ["admin", { bot_creator: "system" }], ["admin", { bot_creator: null }]] as const) {
      expect(noticesForViewer([row(extra)], viewer, members)[0]).toMatchObject({ body: "my PIN is 1234" });
    }
  });

  it("treats as owner-only exactly the kinds the catalogue does", () => {
    const ownerOnly = Object.entries(NOTIFICATION_CATALOGUE).filter(([, kind]) => kind.privacyClass === "owner_only").map(([name]) => name);
    expect([...OWNER_ONLY_KINDS].sort()).toEqual(ownerOnly.sort());
  });
});

describe("the Space's members", () => {
  it("reads them from the members table as it is migrated, for that Space and account only", async () => {
    const table = readFileSync(new URL("../../../infra/migrations/0021_space_members.sql", import.meta.url), "utf8").split("CREATE INDEX")[0]!;
    const fake = createFakeD1([table, "ALTER TABLE space_members ADD COLUMN suspended_at TEXT"]);
    for (const [id, space, tenant, user] of [["1", "s1", "t1", "owner"], ["2", "s1", "t2", "other-account"], ["3", "s2", "t1", "other-space"]]) {
      fake.db.prepare("INSERT INTO space_members (id, space_id, tenant_id, end_user_id) VALUES (?, ?, ?, ?)").run(id!, space!, tenant!, user!);
    }
    expect([...await memberIds(fake as unknown as D1Database, "s1", "t1")]).toEqual(["owner"]);
  });
});
