import { execute, queryAll } from "@naelao/db";

type Sql = Parameters<typeof queryAll>[0];

// The knowledge worker decides who may read a bot's documents from D1 `project_access`. The SpaceDO owns that
// answer, so it copies it there: a bot's current owner, and nobody else. A transferred or deleted bot, or an owner
// who left the Space, loses the row. `bot_access_mirror` remembers what was copied, so only changes are written.

export const BOT_ACCESS_MIRROR_TABLE =
  "CREATE TABLE IF NOT EXISTS bot_access_mirror (project_id TEXT PRIMARY KEY, space_id TEXT NOT NULL, user_id TEXT NOT NULL)";
const OWNER_RANK = 50;

export async function mirrorBotAccess(sql: Sql, db: D1Database): Promise<void> {
  const changes = queryAll<{ project_id: string; space_id: string; want: string }>(sql,
    `SELECT p.id AS project_id, p.space_id, COALESCE(s.user_id, '') AS want FROM projects p
       LEFT JOIN space_members s ON s.space_id = p.space_id AND s.user_id = p.owner_user_id AND p.status = 'active'
       LEFT JOIN bot_access_mirror m ON m.project_id = p.id
      WHERE p.entity_type = 'bot' AND COALESCE(p.role, '') != 'space' AND COALESCE(s.user_id, '') != COALESCE(m.user_id, '')
        AND NOT EXISTS (SELECT 1 FROM space_erasure_tombstones)
      LIMIT 50`);
  const tenants = new Map<string, string | null>();
  for (const change of changes) {
    if (!tenants.has(change.space_id)) {
      const space = await db.prepare("SELECT tenant_id FROM spaces WHERE id = ?").bind(change.space_id).first<{ tenant_id: string }>();
      tenants.set(change.space_id, space?.tenant_id ?? null);
    }
    const tenantId = tenants.get(change.space_id);
    if (!tenantId) continue;
    // One batch: there is never a moment with both the old and the new owner.
    const remove = db.prepare("DELETE FROM project_access WHERE tenant_id = ? AND space_id = ? AND project_id = ?")
      .bind(tenantId, change.space_id, change.project_id);
    await db.batch(change.want ? [remove, db.prepare(
      "INSERT INTO project_access(tenant_id, space_id, project_id, user_id, role_rank, visibility) VALUES(?,?,?,?,?,'private')")
      .bind(tenantId, change.space_id, change.project_id, change.want, OWNER_RANK)] : [remove]);
    if (change.want) execute(sql, "INSERT OR REPLACE INTO bot_access_mirror(project_id, space_id, user_id) VALUES(?,?,?)", change.project_id, change.space_id, change.want);
    else execute(sql, "DELETE FROM bot_access_mirror WHERE project_id = ?", change.project_id);
  }
}
