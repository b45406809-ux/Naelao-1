// G-BE04: Synthetic Monitoring Worker — CF Cron triggered health checks
import { traced, traceHandlers } from "../../../packages/tracing/src/index.js";
interface Env {
  ENVIRONMENT: string;
  PLATFORM_DB: D1Database;
  PLATFORM_API_URL: string;
  /** Shell origin to probe; the shell check is skipped where it is not set. */
  SHELL_URL?: string;
  /** Service binding to the router: a same-account public fetch can fail with error 1042. */
  ROUTER?: Fetcher;
  /** Service binding to the chat service; its check is skipped where it is not set. */
  AGENTS_WORKER?: Fetcher;
  /** "true" turns on the made-up sign-in and the scheduler check. */
  SIGN_IN_PROBE?: string;
  SCHEDULER_PROBE?: string;
  ANALYTICS?: AnalyticsEngineDataset;
}

interface SyntheticResult {
  check_name: string;
  url: string;
  status: number;
  latency_ms: number;
  success: boolean;
  error?: string;
  timestamp: string;
}

export async function runCheck(url: string, name: string): Promise<SyntheticResult> {
  return runCheckWithFetch(url, name, fetch);
}

/** Execute the check batch and persist each result. Kept injectable so local tests can
 * exercise timeout/failure handling, persistence, and alerts without live services. */
export async function runSyntheticCycle(
  env: Omit<Env, "ENVIRONMENT">,
  fetcher: typeof fetch = fetch,
): Promise<SyntheticResult[]> {
  const checks = buildSyntheticChecks(env.PLATFORM_API_URL, env.SHELL_URL, env.SIGN_IN_PROBE === "true");
  const router = env.ROUTER;
  const viaRouter: typeof fetch = router ? (input, init) => traced(router).fetch(input, init) : fetcher;
  const agents = env.AGENTS_WORKER;
  const results = await Promise.all([
    ...checks.map((check) =>
      runCheckWithFetch(check.url, check.name, check.name === "shell_page" ? fetcher : viaRouter, check)),
    // Health only: no chat turn runs, so no model is called.
    ...(agents ? [runCheckWithFetch(new URL("/health", env.PLATFORM_API_URL).href, "chat_service", (input, init) => traced(agents).fetch(input, init))] : []),
    ...(env.SCHEDULER_PROBE === "true" ? [checkScheduler(env.PLATFORM_DB)] : []),
  ]);
  await env.PLATFORM_DB.prepare(
    "DELETE FROM synthetic_results WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')"
  ).run().catch(() => undefined);
  await env.PLATFORM_DB.prepare(
    "DELETE FROM synthetic_daily WHERE day < strftime('%Y-%m-%d', 'now', '-40 days')"
  ).run().catch(() => undefined);
  await Promise.all(results.map(async (result) => {
    await env.PLATFORM_DB.prepare(
      `INSERT INTO synthetic_results (id, check_name, url, status, latency_ms, success, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      crypto.randomUUID(), result.check_name, result.url, result.status, result.latency_ms,
      result.success ? 1 : 0, result.error ?? null, result.timestamp,
    ).run().catch(() => undefined);

    // One row per check per day: what the public status page reads.
    const passed = result.success ? 1 : 0;
    await env.PLATFORM_DB.prepare(
      `INSERT INTO synthetic_daily (check_name, day, total, ok, last_success, last_at) VALUES (?, ?, 1, ?, ?, ?)
       ON CONFLICT(check_name, day) DO UPDATE SET total = total + 1, ok = ok + excluded.ok,
         last_success = excluded.last_success, last_at = excluded.last_at`
    ).bind(result.check_name, result.timestamp.slice(0, 10), passed, passed, result.timestamp).run().catch(() => undefined);

    // Persist alert state in D1 so a minute-by-minute outage produces one notification,
    // while a recovery followed by a new outage produces another.
    await env.PLATFORM_DB.prepare(
      `INSERT INTO synthetic_check_state (check_name, failure_active, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(check_name) DO UPDATE SET failure_active = excluded.failure_active, updated_at = excluded.updated_at
       WHERE synthetic_check_state.failure_active != excluded.failure_active
       RETURNING failure_active`
    ).bind(result.check_name, result.success ? 0 : 1, result.timestamp)
      .first<{ failure_active: number }>().catch(() => null);

    if (env.ANALYTICS) {
      try {
        env.ANALYTICS.writeDataPoint({
          blobs: [result.check_name, result.url, result.success ? "success" : "failure"],
          doubles: [result.latency_ms, result.status], indexes: [result.check_name],
        });
      } catch { /* Analytics Engine is best effort; D1 is the durable record. */ }
    }
    if (!result.success) {
      const state = await env.PLATFORM_DB.prepare(
        "SELECT updated_at FROM synthetic_check_state WHERE check_name = ? AND failure_active = 1"
      ).bind(result.check_name).first<{ updated_at: string }>().catch(() => null);
      if (state) {
        // The failure transition timestamp is stable throughout one outage. Repeated
        // attempts use the same primary key, so a transient D1 write failure retries
        // safely and concurrent cron invocations cannot duplicate the operator alert.
        const failureId = `synthetic:${result.check_name}:${state.updated_at}`;
        const payload = JSON.stringify({ check_name: result.check_name, url: result.url, status: result.status, latency_ms: result.latency_ms, error: result.error });
        await env.PLATFORM_DB.prepare(
          `INSERT OR IGNORE INTO platform_failures (id, message_type, payload_json, failure_reason, failed_at, retry_count, reviewed)
           VALUES (?, 'synthetic_check_failure', ?, ?, ?, 0, 0)`
        ).bind(failureId, payload, `Synthetic check failed: ${result.check_name} (${result.error ?? `HTTP ${result.status}`})`.slice(0, 600), state.updated_at)
          .run().catch(() => undefined);
      }
    }
  }));
  return results;
}

/** Stalled means a job is half an hour overdue and nothing at all has fired in that half hour. */
async function checkScheduler(db: D1Database): Promise<SyntheticResult> {
  const timestamp = new Date().toISOString();
  const start = Date.now();
  const result = { check_name: "scheduled_jobs", url: "d1:scheduled_jobs", timestamp };
  try {
    const since = start - 30 * 60_000;
    const row = await db.prepare(
      `SELECT EXISTS(SELECT 1 FROM scheduled_jobs sj JOIN spaces s ON s.id = sj.space_id AND s.status = 'active'
         WHERE sj.enabled = 1 AND sj.status = 'active' AND sj.quiet_hours_start IS NULL AND sj.next_run_at < ?) AS overdue,
       EXISTS(SELECT 1 FROM scheduled_job_runs WHERE fired_at > ?) AS recent`
    ).bind(since, since).first<{ overdue: number; recent: number }>();
    if (!row) throw new Error("scheduler_state_missing");
    const stalled = row.overdue === 1 && row.recent !== 1;
    return { ...result, status: stalled ? 503 : 200, latency_ms: Date.now() - start, success: !stalled };
  } catch (err) {
    return { ...result, status: 0, latency_ms: Date.now() - start, success: false,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 500) };
  }
}

async function runCheckWithFetch(url: string, name: string, fetcher: typeof fetch, request: Partial<SyntheticCheck> = {}): Promise<SyntheticResult> {
  const timestamp = new Date().toISOString();
  const start = Date.now();
  try {
    const resp = await fetcher(url, {
      signal: AbortSignal.timeout(10_000),
      headers: { "x-synthetic-check": "true", ...(request.body ? { "content-type": "application/json" } : {}) },
      ...(request.method ? { method: request.method, body: request.body ?? null } : {}),
    });
    const success = request.expect ? resp.status === request.expect : resp.ok;
    return { check_name: name, url, status: resp.status, latency_ms: Date.now() - start, success, timestamp };
  } catch (err) {
    return { check_name: name, url, status: 0, latency_ms: Date.now() - start, success: false,
      error: (err instanceof Error ? err.message : String(err)).slice(0, 500), timestamp };
  }
}

export interface SyntheticCheck { name: string; url: string; method?: string; body?: string; expect?: number }

export function buildSyntheticChecks(apiBase: string, shellBase?: string, signIn = false): SyntheticCheck[] {
  const base = apiBase.replace(/\/+$/, "");
  return [
    { name: "router_health", url: `${base}/health` },
    { name: "platform_dependencies", url: `${base}/health/dependencies` },
    ...(shellBase ? [{ name: "shell_page", url: `${shellBase.replace(/\/+$/, "")}/login` }] : []),
    // A made-up account on a reserved domain: "refused" shows the router, the auth worker and its database answer.
    // At one try per 5 minutes it stays well under the router's account lock (20 failures in 15 minutes).
    ...(signIn ? [{ name: "sign_in", url: `${base}/v1/auth/login`, method: "POST", expect: 401,
      body: JSON.stringify({ email: "synthetic-probe@example.invalid", password: "not-a-real-password" }) }] : []),
  ];
}

export default traceHandlers({
  async fetch(_request: Request, env: Env): Promise<Response> {
    return new Response(JSON.stringify({ ok: true, service: "synthetics" }), {
      headers: { "Content-Type": "application/json" },
    });
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runSyntheticCycle(env));
  },
}) satisfies ExportedHandler<Env>;
