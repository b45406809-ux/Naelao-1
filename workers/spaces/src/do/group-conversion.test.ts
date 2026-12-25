import { describe, expect, it } from "vitest";
import { applyMigrations, queryAll, queryOne, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SPACE_DO_MIGRATIONS } from "./SpaceDO.js";
import { convertGroup, previewGroupConversion } from "./group-conversion.js";

describe("group conversion preview (P24.15)", () => {
  it("marks a sound group eligible, keeps doubtful ones with the reason, and writes nothing", () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const sql = storage.sql;
    sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','alex','member')");
    sql.exec("INSERT INTO projects(id,space_id,name,created_by) VALUES('a','s1','A','alex'),('moved','s1','M','sam')");
    const group = (thread: string, bot: string, pool = 0) => {
      sql.exec(`INSERT INTO threads(id,space_id,project_id,title,created_at,updated_at) VALUES('${thread}','s1','${bot}','${thread}','1','1')`);
      sql.exec(`INSERT INTO bot_group_memberships(id,group_thread_id,space_id,member_bot_id,bot_owner_user_id,role,status,created_at,updated_at,group_pool_enabled)
        VALUES('m-${thread}','${thread}','s1','${bot}','alex','host','accepted','1','1',${pool})`);
    };
    group("ok", "a"); group("stale", "moved"); group("pooled", "a", 1);
    sql.exec("INSERT INTO threads(id,space_id,title,group_project_ids,created_at,updated_at) VALUES('old','s1','old','[\"a\"]','1','1')");
    const before = queryOne<{ n: number }>(sql as never, "SELECT total_changes() AS n")!.n;
    const found = Object.fromEntries(previewGroupConversion(sql as never, "s1").map((row) => [row.source_thread_id, [row.phase, row.reason, row.destination_project_id]]));
    expect(found).toEqual({
      ok: ["eligible", null, "shp_from_ok"],
      stale: ["quarantined", "stale_host_ownership", null],
      pooled: ["quarantined", "shared_funding_needs_review", null],
      old: ["quarantined", "no_accepted_host", null],
    });
    expect(queryOne<{ n: number }>(sql as never, "SELECT total_changes() AS n")!.n).toBe(before);
  });
});

describe("converting a group (P24.16/17)", () => {
  it("moves the same chat into a shared Project once, keeping grants and history", () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const sql = storage.sql;
    sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','alex','member'),('s1','sam','member')");
    sql.exec("INSERT INTO projects(id,space_id,name,created_by) VALUES('a','s1','A','alex'),('b','s1','B','sam')");
    sql.exec("INSERT INTO threads(id,space_id,project_id,title,session_id,group_project_ids,created_at,updated_at) VALUES('g','s1','a','Launch','se','[\"a\",\"b\"]','1','1')");
    sql.exec("INSERT INTO bot_group_memberships(id,group_thread_id,space_id,member_bot_id,bot_owner_user_id,role,status,created_at,updated_at) VALUES('h','g','s1','a','alex','host','accepted','1','1')");
    sql.exec(`INSERT INTO bot_group_memberships(id,group_thread_id,space_id,member_bot_id,bot_owner_user_id,role,status,requested_preset,accepted_preset,accepted_at,invited_by,created_at,updated_at)
      VALUES('guest','g','s1','b','sam','guest','accepted','shared_files','shared_files','1','alex','1','1')`);
    expect(convertGroup(sql as never, "s1", "g", "sam", false).status).toBe(404);
    expect(convertGroup(sql as never, "s1", "g", "alex", false)).toMatchObject({ status: 201, body: { id: "shp_from_g", title: "Launch" } });
    expect(queryOne(sql as never, "SELECT project_id, session_id, group_project_ids FROM threads WHERE id='g'")).toEqual({ project_id: "shp_from_g", session_id: "se", group_project_ids: null });
    expect(queryAll(sql as never, "SELECT principal_type,principal_id,role,status,accepted_preset FROM shared_project_memberships ORDER BY principal_type,principal_id")).toEqual([
      { principal_type: "bot", principal_id: "a", role: "lead", status: "active", accepted_preset: "read_only" },
      { principal_type: "bot", principal_id: "b", role: "participant", status: "active", accepted_preset: "shared_files" },
      { principal_type: "human", principal_id: "alex", role: "owner", status: "active", accepted_preset: null },
      { principal_type: "human", principal_id: "sam", role: "member", status: "active", accepted_preset: null },
    ]);
    expect(queryOne(sql as never, "SELECT COUNT(*) AS n FROM bot_group_memberships")).toEqual({ n: 0 });
    // Asked again (or after an interruption) it is the same Project and nothing is copied twice.
    expect(convertGroup(sql as never, "s1", "g", "alex", false)).toEqual({ status: 200, body: { id: "shp_from_g", converted: false } });
  });
});

describe("converting a Group whose host paid for guests", () => {
  it("keeps the host bot's daily limit behind the Project, and waits when there is no limit", () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const sql = storage.sql;
    sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','alex','member')");
    sql.exec("INSERT INTO projects(id,space_id,name,created_by) VALUES('a','s1','A','alex')");
    sql.exec("INSERT INTO threads(id,space_id,project_id,title,created_at,updated_at) VALUES('g','s1','a','Paid','1','1')");
    sql.exec(`INSERT INTO bot_group_memberships(id,group_thread_id,space_id,member_bot_id,bot_owner_user_id,role,status,created_at,updated_at,group_pool_enabled)
      VALUES('h','g','s1','a','alex','host','accepted','1','1',1)`);
    expect(convertGroup(sql as never, "s1", "g", "alex", false).body).toMatchObject({ reason: "shared_funding_needs_review" });
    sql.exec("UPDATE projects SET daily_spend_cap_credits=50 WHERE id='a'");
    expect(convertGroup(sql as never, "s1", "g", "alex", false).status).toBe(201);
    expect(queryAll(sql as never, "SELECT project_id,bot_id,enabled_by FROM shared_project_funding")).toEqual([{ project_id: "shp_from_g", bot_id: "a", enabled_by: "alex" }]);
  });
});
