import { execute, queryAll, queryOne } from "@naelao/db";

type Sql = Parameters<typeof queryOne>[0];

/**
 * D03.W3: bots are reached by their owner, not by being "public". The Space's own bot stays shared. What was changed
 * is recorded, so it can be put back with
 * `UPDATE projects SET visibility='public' WHERE id IN (SELECT project_id FROM retired_public_bots)`.
 */
export function retirePublicBots(sql: Sql, now: number): string[] {
  const found = queryAll<{ id: string }>(sql,
    "SELECT id FROM projects WHERE visibility = 'public' AND entity_type = 'bot' AND COALESCE(role, '') != 'space'").map((row) => row.id);
  if (!found.length) return [];
  execute(sql, "CREATE TABLE IF NOT EXISTS retired_public_bots (project_id TEXT PRIMARY KEY, retired_at TEXT NOT NULL)");
  for (const id of found) {
    execute(sql, "INSERT OR IGNORE INTO retired_public_bots(project_id, retired_at) VALUES(?, ?)", id, new Date(now).toISOString());
    execute(sql, "UPDATE projects SET visibility = 'private' WHERE id = ?", id);
  }
  return found;
}
