import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { attachDepartmentLeads, parseLeadPatch, setDepartmentLead } from "./department-leads.js";
import { PLATFORM_SCHEMA, sqliteD1 } from "./sqlite-d1-test-helpers.js";

const migration = readFileSync(join(__dirname, "../../../infra/migrations/0316_space_chat_retention.sql"), "utf8");

function harness() {
  const { db, platform } = sqliteD1(PLATFORM_SCHEMA + migration);
  db.exec(`INSERT INTO space_members (id,space_id,tenant_id,end_user_id,role,suspended_at) VALUES
    ('m1','s1','t1','ann','member',NULL),('m2','s1','t1','sus','member','2026-01-01'),('m3','s2','t1','other','member',NULL)`);
  const set = (leadEndUserId: string | null, departmentExists = true, departmentId = "d1") =>
    setDepartmentLead(platform, { tenantId: "t1", spaceId: "s1", departmentId, leadEndUserId, actorId: "own", departmentExists });
  return { db, platform, set };
}

describe("department leads", () => {
  it("parses the PATCH field", () => {
    expect(parseLeadPatch({ name: "x" })).toEqual({ kind: "none" });
    expect(parseLeadPatch({ lead_end_user_id: null })).toEqual({ kind: "set", leadEndUserId: null });
    expect(parseLeadPatch({ lead_end_user_id: "eu_1" })).toEqual({ kind: "set", leadEndUserId: "eu_1" });
    expect(parseLeadPatch({ lead_end_user_id: 4 })).toEqual({ kind: "invalid" });
    expect(parseLeadPatch({ lead_end_user_id: "a b" })).toEqual({ kind: "invalid" });
  });

  it("requires the lead to be an active member of this Space", async () => {
    const h = harness();
    expect(await h.set("other")).toEqual({ ok: false, status: 400, error_code: "lead_must_be_member" });
    expect(await h.set("sus")).toEqual({ ok: false, status: 400, error_code: "lead_must_be_member" });
    expect(await h.set("nobody")).toEqual({ ok: false, status: 400, error_code: "lead_must_be_member" });
    expect(await h.set("ann", false)).toEqual({ ok: false, status: 404, error_code: "department_not_found" });
    expect(await h.set("ann", true, "s1")).toEqual({ ok: false, status: 404, error_code: "department_not_found" });
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM space_department_leads").get()).toEqual({ n: 0 });
  });

  it("sets, lists, hides a departed lead and clears", async () => {
    const h = harness();
    expect(await h.set("ann")).toEqual({ ok: true });
    const listed = await attachDepartmentLeads(h.platform, "t1", "s1", [{ id: "d1", name: "Front" }, { id: "d2", name: "Back" }]);
    expect(listed).toEqual([{ id: "d1", name: "Front", lead_end_user_id: "ann" }, { id: "d2", name: "Back", lead_end_user_id: null }]);
    h.db.exec("UPDATE space_members SET suspended_at='2026-02-01' WHERE end_user_id='ann'");
    expect((await attachDepartmentLeads(h.platform, "t1", "s1", [{ id: "d1" }]))[0]!.lead_end_user_id).toBeNull();
    expect(await h.set(null)).toEqual({ ok: true });
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM space_department_leads").get()).toEqual({ n: 0 });
    expect(h.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE event_type='space_department_lead_changed'").get()).toEqual({ n: 2 });
  });
});
