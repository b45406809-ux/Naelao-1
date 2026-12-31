// 11.G2: an agent DO's chat transcripts and run history, for `handleSessionMemory`. `whole`: everything in this DO
// is one person's. Otherwise only runs recorded as theirs (run state, trace, paused or interrupted rows name the
// requesting user; `theirs` adds run ids known from elsewhere). Rows from before that was recorded stay.
interface Sql { exec(query: string, ...params: unknown[]): { toArray(): unknown[] } }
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
