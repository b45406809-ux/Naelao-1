import { execute, queryAll } from "@naelao/db";

type Sql = Parameters<typeof queryAll>[0];

// The knowledge worker decides who may read a bot's documents from D1 `project_access`. The SpaceDO owns that
// answer, so it copies it there: a bot's current owner and nobody else; for the Space's own bot, the Space's owner and
// admins; for a shared Project, its active human members. A transferred or deleted bot or Project, or a person who
// left or lost the role, loses the row. `bot_access_mirror`
// remembers what was copied (`user:rank,…`), so only changes are written.

export const BOT_ACCESS_MIRROR_TABLE =
  "CREATE TABLE IF NOT EXISTS bot_access_mirror (project_id TEXT PRIMARY KEY, space_id TEXT NOT NULL, user_id TEXT NOT NULL)";
export async function mirrorBotAccess(sql: Sql, db: D1Database): Promise<void> {
  const changes = queryAll<{ project_id: string; space_id: string; want: string }>(sql,
    `SELECT * FROM (SELECT p.id AS project_id, p.space_id, COALESCE(CASE WHEN p.status != 'active' THEN ''
         WHEN p.entity_type = 'shared_project' THEN (SELECT group_concat(g.principal_id || CASE g.role WHEN 'owner' THEN ':50' WHEN 'admin' THEN ':40' ELSE ':20' END)
           FROM shared_project_memberships g WHERE g.project_id = p.id AND g.principal_type = 'human' AND g.status = 'active')
         WHEN p.role = 'space' THEN (SELECT group_concat(a.user_id || CASE a.role WHEN 'owner' THEN ':50' ELSE ':40' END)
           FROM space_members a WHERE a.space_id = p.space_id AND a.role IN ('owner', 'admin'))
         ELSE (SELECT s.user_id || ':50' FROM space_members s WHERE s.space_id = p.space_id AND s.user_id = p.owner_user_id) END, '') AS want,
         COALESCE(m.user_id, '') AS had
       FROM projects p LEFT JOIN bot_access_mirror m ON m.project_id = p.id
      WHERE p.entity_type IN ('bot', 'shared_project') AND NOT EXISTS (SELECT 1 FROM space_erasure_tombstones))
      WHERE want != had LIMIT 50`);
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
    await db.batch([remove, ...(change.want ? change.want.split(",") : []).map((entry) => {
      const at = entry.lastIndexOf(":");
      return db.prepare("INSERT INTO project_access(tenant_id, space_id, project_id, user_id, role_rank, visibility) VALUES(?,?,?,?,?,'private')")
        .bind(tenantId, change.space_id, change.project_id, entry.slice(0, at), Number(entry.slice(at + 1)));
    })]);
    if (change.want) execute(sql, "INSERT OR REPLACE INTO bot_access_mirror(project_id, space_id, user_id) VALUES(?,?,?)", change.project_id, change.space_id, change.want);
    else execute(sql, "DELETE FROM bot_access_mirror WHERE project_id = ?", change.project_id);
  }
}
