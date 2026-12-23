import { describe, expect, it } from "vitest";
import { applyMigrations, queryOne, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SPACE_DO_MIGRATIONS } from "./SpaceDO.js";
import { previewGroupConversion } from "./group-conversion.js";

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
