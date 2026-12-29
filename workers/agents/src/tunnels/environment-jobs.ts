/** Long jobs on connected computers, kept where every run can read them. A helper's own receipt lives in that
 *  helper's storage, so the next turn's helper would never find it. Reading only: dispatch and replay protection
 *  stay with ExecutionSessions. */
export interface EnvironmentJob {
  session_id: string; action_id: string; command: string; environment_id: string;
  request_id: string; request_run_id: string; reservation_id: string;
}
export interface EnvironmentJobScope { tenantId: string; spaceId: string; projectId: string; actorId: string }
export interface EnvironmentJobs { record(job: EnvironmentJob): Promise<void>; list(): Promise<EnvironmentJob[]> }

export function environmentJobs(db: D1Database, scope: EnvironmentJobScope): EnvironmentJobs {
  const who = [scope.tenantId, scope.spaceId, scope.projectId, scope.actorId];
  return {
    async record(job) {
      await db.prepare(`INSERT OR REPLACE INTO environment_jobs (tenant_id, space_id, project_id, actor_id, session_id, action_id,
        command, environment_id, request_id, request_run_id, reservation_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(...who, job.session_id, job.action_id, job.command.slice(0, 200), job.environment_id, job.request_id, job.request_run_id, job.reservation_id, Date.now()).run();
    },
    async list() {
      const rows = await db.prepare(`SELECT session_id, action_id, command, environment_id, request_id, request_run_id, reservation_id
        FROM environment_jobs WHERE tenant_id = ? AND space_id = ? AND project_id = ? AND actor_id = ? ORDER BY created_at DESC LIMIT 10`)
        .bind(...who).all<EnvironmentJob>();
      return rows.results ?? [];
    },
  };
}
