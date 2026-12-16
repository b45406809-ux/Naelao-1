import { describe, expect, it } from "vitest";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./SpaceDO.js";

// D04.M1.1 (A-D04-M1.1-1): migration 190 maps every legacy thread shape to a chat kind.
type Shape = {
  id: string; kind: string; tier: string; createdBy: string | null; systemInternal: number;
  groupProjectIds: string | null; humanAuthors: string[]; expected: string | null;
};
const shapes: Shape[] = [
  { id: "s01", kind: "primary", tier: "tier_4_scratchpad", createdBy: "alice", systemInternal: 0, groupProjectIds: null, humanAuthors: ["alice"], expected: "owner" },
  { id: "s02", kind: "primary", tier: "tier_1_team", createdBy: null, systemInternal: 0, groupProjectIds: null, humanAuthors: [], expected: "group" },
  { id: "s03", kind: "primary", tier: "tier_2_task", createdBy: "alice", systemInternal: 0, groupProjectIds: null, humanAuthors: ["alice"], expected: "owner" },
  { id: "s04", kind: "primary", tier: "tier_2_task", createdBy: "alice", systemInternal: 0, groupProjectIds: null, humanAuthors: ["alice", "bob"], expected: "group" },
  { id: "s05", kind: "primary", tier: "tier_2_task", createdBy: null, systemInternal: 0, groupProjectIds: null, humanAuthors: [], expected: "group" },
  { id: "s06", kind: "primary", tier: "tier_2_task", createdBy: "alice", systemInternal: 0, groupProjectIds: '["p1","p2"]', humanAuthors: ["alice"], expected: "group" },
  { id: "s07", kind: "channel", tier: "tier_3_consult", createdBy: null, systemInternal: 0, groupProjectIds: null, humanAuthors: [], expected: "customer" },
  { id: "s08", kind: "channel", tier: "tier_3_consult", createdBy: null, systemInternal: 1, groupProjectIds: null, humanAuthors: [], expected: "customer" },
  { id: "s09", kind: "sub_agent", tier: "tier_3_consult", createdBy: null, systemInternal: 1, groupProjectIds: null, humanAuthors: [], expected: null },
  { id: "s10", kind: "primary", tier: "tier_3_consult", createdBy: "alice", systemInternal: 1, groupProjectIds: null, humanAuthors: [], expected: null },
  { id: "s11", kind: "primary", tier: "tier_4_scratchpad", createdBy: "alice", systemInternal: 1, groupProjectIds: null, humanAuthors: ["alice"], expected: null },
  { id: "s12", kind: "primary", tier: "tier_2_task", createdBy: "alice", systemInternal: 0, groupProjectIds: null, humanAuthors: [], expected: "owner" },
];

describe("threads.chat_kind migration (D04.M1.1)", () => {
  it("maps the 12 legacy shapes to owner, group, customer or internal", () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T },
      SPACE_DO_MIGRATIONS.filter((m) => m.version < 190));
    for (const shape of shapes) {
      const sessionId = `session-${shape.id}`;
      storage.sql.exec("INSERT INTO sessions(id,space_id,tenant_id,status) VALUES(?, 's1', 't1', 'active')", sessionId);
      storage.sql.exec(
        `INSERT INTO threads(id,space_id,project_id,title,status,thread_kind,thread_tier,created_by,system_internal,group_project_ids,session_id,created_at,updated_at)
         VALUES(?, 's1', 'p1', ?, 'active', ?, ?, ?, ?, ?, ?, '2026-01-01', '2026-01-01')`,
        shape.id, shape.id, shape.kind, shape.tier, shape.createdBy, shape.systemInternal, shape.groupProjectIds, sessionId);
      shape.humanAuthors.forEach((author, index) => storage.sql.exec(
        "INSERT INTO messages(id,session_id,role,content,author_type,author_id,created_at) VALUES(?,?, 'user', 'hi', 'user', ?, '2026-01-01')",
        `${shape.id}-m${index}`, sessionId, author));
    }
    const migration = SPACE_DO_MIGRATIONS.find((m) => m.version === 190);
    expect(migration).toBeDefined();
    for (const statement of migration!.up.split(";\n").map((s) => s.trim()).filter(Boolean)) storage.sql.exec(statement);

    const rows = storage.sql.exec("SELECT id, chat_kind FROM threads ORDER BY id").toArray() as Array<{ id: string; chat_kind: string | null }>;
    expect(Object.fromEntries(rows.map((r) => [r.id, r.chat_kind]))).toEqual(
      Object.fromEntries(shapes.map((s) => [s.id, s.expected])));
  });

  it("gives a newly created thread the same kind the migration would", async () => {
    const storage = createDOStorage();
    applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "chat-kind-test" } as never);
    storage.sql.exec("INSERT INTO projects(id,space_id,name,visibility,status,default_agent_id,created_by,owner_user_id) VALUES('p1','s1','P1','private','active','agent','alice','alice')");
    storage.sql.exec("INSERT INTO project_members(project_id,user_id,role) VALUES('p1','alice','owner')");
    storage.sql.exec("INSERT INTO space_members(space_id,user_id,role) VALUES('s1','alice','member')");
    const create = async (id: string, body: Record<string, unknown>) => {
      const response = await space.fetch(new Request("http://space/threads", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, space_id: "s1", project_id: "p1", ...body }) }));
      expect(response.status).toBe(201);
      return (storage.sql.exec("SELECT chat_kind FROM threads WHERE id = ?", id).toArray() as Array<{ chat_kind: string | null }>)[0]?.chat_kind;
    };
    expect(await create("n-owner", { created_by: "alice" })).toBe("owner");
    expect(await create("n-group", { created_by: "alice", thread_tier: "tier_1_team" })).toBe("group");
    expect(await create("n-customer", { created_by: "alice", thread_kind: "channel", thread_tier: "tier_3_consult", system_internal: false })).toBe("customer");
    expect(await create("n-internal", { created_by: "alice", thread_kind: "sub_agent" })).toBeNull();
  });
});
