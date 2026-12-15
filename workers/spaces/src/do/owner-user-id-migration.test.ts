import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

type Storage = { sql: SqlStorage; transactionSync<T>(closure: () => T): T };

describe("D03.W1 projects.owner_user_id migration (v188)", () => {
  it("backfills each bot from the project owner row, then the creator, then the Space owner", () => {
    const storage = createDOStorage();
    const sql = storage.sql as unknown as { exec(query: string, ...bindings: unknown[]): unknown };
    // Apply everything before the owner column, then insert rows in the old shape.
    applyMigrations(storage as unknown as Storage, SPACE_DO_MIGRATIONS.filter(m => m.version <= 187));
    sql.exec("INSERT INTO space_members (space_id, user_id, role) VALUES ('s1', 'space-owner', 'owner')");
    sql.exec("INSERT INTO projects (id, space_id, name, status, created_by) VALUES ('with-owner-row', 's1', 'A', 'active', 'creator-a')");
    sql.exec("INSERT INTO project_members (project_id, user_id, role) VALUES ('with-owner-row', 'member-owner', 'owner')");
    sql.exec("INSERT INTO projects (id, space_id, name, status, created_by) VALUES ('creator-only', 's1', 'B', 'active', 'creator-b')");
    sql.exec("INSERT INTO projects (id, space_id, name, status, created_by) VALUES ('space-owner-only', 's1', 'C', 'active', NULL)");
    sql.exec("INSERT INTO projects (id, space_id, name, status, created_by) VALUES ('system-bot', 'other-space', 'Space', 'active', NULL)");

    applyMigrations(storage as unknown as Storage, SPACE_DO_MIGRATIONS);
    const owners = Object.fromEntries((sql.exec("SELECT id, owner_user_id FROM projects ORDER BY id").toArray() as Array<{ id: string; owner_user_id: string | null }>)
      .map(row => [row.id, row.owner_user_id]));
    expect(owners).toEqual({
      "creator-only": "creator-b",
      "space-owner-only": "space-owner",
      "system-bot": null,
      "with-owner-row": "member-owner",
    });
  });
});
