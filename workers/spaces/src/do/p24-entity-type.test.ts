import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

// P24.02 registry typing: `projects.entity_type` is `bot` for every existing row and for a fresh row, and an
// unknown type is refused by the database (fails closed). Upgrade is checked on a populated older schema.
type Storage = { sql: SqlStorage; transactionSync<T>(closure: () => T): T };

describe("P24.02 projects.entity_type", () => {
  it("upgrades a populated schema: existing rows become bots and keep their agent binding", () => {
    const storage = createDOStorage();
    const before = SPACE_DO_MIGRATIONS.filter((m) => m.version < 193);
    applyMigrations(storage as unknown as Storage, before);
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_at) VALUES('bot-1','s1','Alex','private','active','agent-1','2026-01-01T00:00:00Z')");
    applyMigrations(storage as unknown as Storage, SPACE_DO_MIGRATIONS);
    const rows = storage.sql.exec("SELECT id, entity_type, default_agent_id FROM projects").toArray();
    expect(rows).toEqual([{ id: "bot-1", entity_type: "bot", default_agent_id: "agent-1" }]);
  });

  it("a fresh row defaults to bot, and an unknown type is refused", () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as Storage, SPACE_DO_MIGRATIONS);
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_at) VALUES('bot-2','s1','Sam','private','active','agent-2','2026-01-01T00:00:00Z')");
    expect(storage.sql.exec("SELECT entity_type FROM projects WHERE id='bot-2'").toArray()).toEqual([{ entity_type: "bot" }]);
    expect(() => storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,created_at,entity_type) VALUES('x','s1','X','private','active','2026-01-01T00:00:00Z','robot')")).toThrow();
  });
});
