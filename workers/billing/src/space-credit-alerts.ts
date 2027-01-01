// 11.G1: tell a Space when its plan credits cross 50/80/100%. In-app only; no money moves.
// The Spaces worker owns the plan and the saved thresholds; this only counts and posts.
import { errorLabel } from "@naelao/http";
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { traced } from "@naelao/tracing";
import { DEFAULT_USAGE_ALERT_THRESHOLDS, evaluateUsageAlerts } from "./usage-alerts.js";

interface AlertEnv { PLATFORM_DB: D1Database; PLATFORM_SECRET: string; SPACES_WORKER?: Fetcher }
interface PlanView { plan?: { cycle_start?: string; cycle_end?: string; included_credits?: number } | null; alert_thresholds?: number[] }

async function toSpaces(env: AlertEnv, tenantId: string, spaceId: string, path: string, body?: unknown): Promise<Response> {
  return traced(env.SPACES_WORKER!).fetch(await signInternalRequest(new Request(`http://spaces-worker${path.replace(":id", encodeURIComponent(spaceId))}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, tenantId) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env.PLATFORM_SECRET));
}

async function checkSpace(env: AlertEnv, tenantId: string, spaceId: string, now: Date): Promise<boolean> {
  const response = await toSpaces(env, tenantId, spaceId, "/spaces/:id/plan");
  if (!response.ok) return false;
  const view = await response.json<PlanView>();
  const { cycle_start: start, cycle_end: end, included_credits: included } = view.plan ?? {};
  if (!start || !end || !included || Date.parse(end) <= now.getTime()) return false;
  // recorded_at holds both `YYYY-MM-DD HH:MM:SS` and ISO text: bound by day for the index, compare exactly with julianday.
  const spent = await env.PLATFORM_DB.prepare(`SELECT COALESCE(SUM(CASE WHEN charge_micros IS NOT NULL THEN charge_micros / 10000.0 ELSE cost_credits END),0) AS credits
      FROM usage_events WHERE org_id=? AND space_id=? AND recorded_at>=? AND julianday(recorded_at)>=julianday(?) AND julianday(recorded_at)<julianday(?)`)
    .bind(tenantId, spaceId, start.slice(0, 10), start, end).first<{ credits: number }>();
  const crossed = evaluateUsageAlerts({ current: spent?.credits ?? 0, limit: included, thresholds: view.alert_thresholds ?? DEFAULT_USAGE_ALERT_THRESHOLDS });
  const fresh: number[] = [];
  for (const { threshold } of crossed) {
    const claim = await env.PLATFORM_DB.prepare("INSERT OR IGNORE INTO space_credit_alerts(tenant_id,space_id,cycle_start,threshold) VALUES(?,?,?,?)")
      .bind(tenantId, spaceId, start, threshold).run();
    if (claim.meta.changes) fresh.push(threshold);
  }
  if (!fresh.length) return false;
  const { percent } = crossed[0]!, out = percent >= 100;
  const delivered = await toSpaces(env, tenantId, spaceId, "/internal/spaces/:id/notifications", {
    space_id: spaceId, kind: "usage_alert", severity: out ? "critical" : "warning", related_id: `usage-alert:${start}:${Math.max(...fresh)}`,
    title: out ? "This month's credits are used up" : `${percent}% of this month's credits are used`,
    body: out ? `Bots go on when the plan renews on ${end.slice(0, 10)}, or on a bigger plan.` : `The plan renews on ${end.slice(0, 10)}. You can see what uses credits under Usage.`,
  }).catch(() => null);
  if (delivered?.ok) return true;
  // Not delivered: release the claim so the next run tries again.
  for (const threshold of fresh) await env.PLATFORM_DB.prepare("DELETE FROM space_credit_alerts WHERE tenant_id=? AND space_id=? AND cycle_start=? AND threshold=?")
    .bind(tenantId, spaceId, start, threshold).run();
  return false;
}

/** Checks the Spaces that used something since yesterday. */
export async function runSpaceCreditAlerts(env: AlertEnv, now = new Date()): Promise<{ checked: number; sent: number }> {
  if (!env.SPACES_WORKER) return { checked: 0, sent: 0 };
  const since = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  const { results } = await env.PLATFORM_DB.prepare("SELECT DISTINCT org_id, space_id FROM usage_events WHERE recorded_at>=? AND space_id IS NOT NULL LIMIT 500")
    .bind(since).all<{ org_id: string; space_id: string }>();
  let sent = 0;
  for (const row of results ?? []) {
    try { if (await checkSpace(env, row.org_id, row.space_id, now)) sent++; }
    catch (error) { console.warn(JSON.stringify({ event: "space_credit_alert_failed", space_id: row.space_id, reason: errorLabel(error) })); }
  }
  return { checked: results?.length ?? 0, sent };
}
