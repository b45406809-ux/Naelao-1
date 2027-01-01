// 11.G2: an agent DO's chat transcripts and run history, for `handleSessionMemory`. `whole`: everything in this DO
// is one person's. Otherwise only runs recorded as theirs (run state, trace, paused or interrupted rows name the
// requesting user; `theirs` adds run ids known from elsewhere). Rows from before that was recorded stay.
interface Sql { exec(query: string, ...params: unknown[]): { toArray(): unknown[] } }
export interface Kv {
  get?(key: string): Promise<unknown>;
  list?(options: { prefix: string }): Promise<Map<string, unknown>>;
  delete(key: string): Promise<unknown>;
}
type Row = Record<string, unknown>;

/** `run`: the column holding the run id. `keep`: exported columns (none: erased only). */
const TABLES: Array<{ table: string; run?: string; keep?: string[] }> = [
  { table: "suspended_runs", run: "run_id", keep: ["run_id", "session_id", "goal", "action_name", "action_input_json", "steps_json", "status", "created_at"] },
  { table: "interrupted_runs", run: "run_id", keep: ["run_id", "session_id", "goal", "reason", "steps_json", "status", "created_at"] },
  { table: "agent_runs", run: "id", keep: ["id", "session_id", "goal", "react_steps", "final_answer", "error", "created_at"] },
  { table: "run_state", run: "run_id", keep: ["run_id", "session_id", "status", "partial_answer", "terminal_json", "started_at"] },
  { table: "run_stream", run: "run_id", keep: ["run_id", "seq", "step_json"] },
  { table: "run_traces", run: "run_id", keep: ["run_id", "seq", "phase", "name", "ok", "detail", "ts", "narration", "params", "output", "message"] },
  { table: "run_wal", run: "run_id", keep: ["run_id", "tool_name", "tool_args", "result"] },
  { table: "sub_agents", run: "parent_run_id", keep: ["id", "parent_run_id", "goal", "status", "result", "error"] },
  { table: "plan_steps", run: "run_id", keep: ["run_id", "step_text", "status"] },
  { table: "token_buffer", run: "run_id" },
  { table: "action_ledger", run: "ledger_key" },
  { table: "action_claims", run: "ledger_key" },
  { table: "conversation_summaries", keep: ["session_id", "summary", "updated_at"] },
  { table: "messages", keep: ["session_id", "role", "content", "tool_name", "created_at"] },
  { table: "archived_messages", keep: ["session_id", "role", "content", "created_at"] },
  { table: "sessions" },
];

export function transcripts(sql: Sql, present: ReadonlySet<string>, action: "export" | "erase", userId: string, whole: boolean,
  limit: number, theirs: readonly string[] = []): Record<string, Row[]> {
  // Collected first: these rows are among the ones erased below.
  const runs = new Set<unknown>(theirs);
  if (!whole) for (const table of ["run_state", "run_traces"]) {
    // An object that has not run since the column was added has nothing attributed here.
    if (!present.has(table) || !(sql.exec(`PRAGMA table_info(${table})`).toArray() as Row[]).some((column) => column.name === "user_id")) continue;
    for (const row of sql.exec(`SELECT DISTINCT run_id FROM ${table} WHERE user_id = ?`, userId).toArray() as Row[]) runs.add(row.run_id);
  }
  if (!whole) for (const [table, next] of [["suspended_runs", "resumed_run_id"], ["interrupted_runs", "continued_run_id"]] as const) {
    if (!present.has(table)) continue;
    for (const row of sql.exec(`SELECT * FROM ${table} WHERE user_id = ?`, userId).toArray() as Row[])
      for (const id of [row.run_id, row[next]]) if (id) runs.add(id);
  }
  const ids = JSON.stringify([...runs]);
  const out: Record<string, Row[]> = {};
  for (const { table, run, keep } of TABLES) {
    if (!present.has(table) || (!whole && (!run || !runs.size))) continue;
    const where = whole ? "" : ` WHERE ${run} IN (SELECT value FROM json_each(?))`;
    const params = whole ? [] : [ids];
    if (action === "erase") sql.exec(`DELETE FROM ${table}${where}`, ...params);
    else if (keep) {
      // SELECT * then pick: an object that has not run since a column was added does not have it yet.
      const rows = (sql.exec(`SELECT * FROM ${table}${where} LIMIT ${limit}`, ...params).toArray() as Row[])
        .map((row) => Object.fromEntries(keep.filter((column) => row[column] != null).map((column) => [column, row[column]])));
      if (rows.length) out[table] = rows;
    }
  }
  return out;
}

/** A goal's key/value entries, each `<prefix><goal hash>`. */
const GOAL_KEYS = ["goal-dag:", "goal-activity:metadata:", "task-blackboard:messages:", "task-blackboard:scope:", "goal-task-communication:"] as const;
const ACTOR_INDEX = "goal-activity:actor-index:";

/** Durable goal journals and what is filed under them. A journal names its person since 11.G2; `whole` takes all. */
export async function goalJournals(sql: Sql, present: ReadonlySet<string>, kv: Kv | undefined, action: "export" | "erase", userId: string,
  whole: boolean, limit: number): Promise<Record<string, unknown[]>> {
  const named = present.has("goal_dag_journals")
    && (sql.exec("PRAGMA table_info(goal_dag_journals)").toArray() as Row[]).some((column) => column.name === "user_id");
  const rows = !present.has("goal_dag_journals") || (!whole && !named) ? [] : sql.exec(
    `SELECT * FROM goal_dag_journals${whole ? "" : " WHERE user_id = ?"}`, ...(whole ? [] : [userId])).toArray() as Row[];
  const journalKeys = rows.map((row) => row.journal_key as string);
  const ids = JSON.stringify(journalKeys);
  const filed = new Map<string, unknown>();
  if (whole) for (const prefix of [...GOAL_KEYS, "goal-activity:index:", ACTOR_INDEX])
    for (const [key, value] of await kv?.list?.({ prefix }) ?? []) filed.set(key, value);
  else for (const journalKey of journalKeys) for (const prefix of GOAL_KEYS) {
    const key = prefix + journalKey.slice("goal-dag:".length);
    const value = await kv?.get?.(key);
    if (value !== undefined) filed.set(key, value);
  }
  const out: Record<string, unknown[]> = {};
  if (action === "export") {
    const add = (name: string, found: unknown[]) => { if (found.length) out[name] = found.slice(0, limit); };
    add("goal_journals", rows.map((row) => ({ journal_key: row.journal_key, journal_json: row.journal_json, updated_at: row.updated_at })));
    if (present.has("goal_budget_resumes") && journalKeys.length) add("goal_budget_resumes", sql.exec(
      `SELECT journal_key, objective, tasks_json, status, created_at FROM goal_budget_resumes WHERE journal_key IN (SELECT value FROM json_each(?)) LIMIT ${limit}`, ids).toArray());
    // The indexes and peer routing hold only ids.
    add("goal_records", [...filed].filter(([key]) => /^(goal-dag:|goal-activity:metadata:|task-blackboard:)/.test(key)).map(([key, value]) => ({ key, value })));
    return out;
  }
  // The person's own list of their goals is named after them.
  if (!whole) for (const key of (await kv?.list?.({ prefix: ACTOR_INDEX }) ?? new Map()).keys())
    if (key.endsWith(`:${encodeURIComponent(userId)}`)) filed.set(key, null);
  for (const key of filed.keys()) await kv!.delete(key);
  // The journals go last: a retry after a failure above still finds them.
  for (const table of ["goal_budget_resumes", "goal_credit_reservations", "goal_dag_journals"]) {
    if (present.has(table) && journalKeys.length) sql.exec(`DELETE FROM ${table} WHERE journal_key IN (SELECT value FROM json_each(?))`, ids);
  }
  return out;
}
