import { cronDueAtInZone } from "@naelao/events";
import { errorLabel } from "@naelao/http";
import type { Context, Hono } from "hono";

/**
 * One view of a partner's clients and alerts when a client's scheduled work breaks (master spec Part 33, 33.4a).
 * A client's admin has to accept the partner's invite first. The partner then sees health facts only: a fixed
 * problem kind, a time, a count and credits used. No chat, file, result, error text or name the client created.
 * Mounted by partner-releases, behind the same flag.
 */
export type ProblemKind = "run_failed" | "run_missed" | "schedule_stopped" | "limit_near" | "limit_reached";
export interface Problem { kind: ProblemKind; at: number; key: string }
export interface ClientHealth { state: "working" | "needs_attention" | "stopped"; last_good_run: number | null; problems: Problem[] }

const DAY = 86_400_000;
/** A run this late has not happened: the sweep looks every minute and retries within the hour. */
export const MISSED_AFTER_MS = 3_600_000;
/** Failures in a row after which a schedule that is off is taken to have broken rather than been switched off. */
const BROKEN_AFTER = 3;
const MAX_CLIENTS = 100;
const INVITE_LIFE_MS = 14 * DAY;
export const SHARED_WITH_PARTNER = ["whether scheduled work ran, failed or is late, and when", "credits used this month", "they can set a monthly limit on your usage"];

export async function clientHealth(db: D1Database, tenantId: string, spaceId: string, linkedAt: number, now: number): Promise<ClientHealth> {
  const active = await db.prepare("SELECT 1 AS ok FROM spaces WHERE id=? AND tenant_id=? AND status='active'").bind(spaceId, tenantId).first();
  if (!active) return { state: "stopped", last_good_run: null, problems: [] };
  const since = Math.max(linkedAt, now - DAY);
  const good = await db.prepare("SELECT MAX(fired_at) AS at FROM scheduled_job_runs WHERE space_id=? AND tenant_id=? AND ok=1 AND skipped_busy=0 AND fired_at>=?")
    .bind(spaceId, tenantId, linkedAt).first<{ at: number | null }>();
  const failed = await db.prepare(`SELECT job_id, MAX(fired_at) AS at FROM scheduled_job_runs
    WHERE space_id=? AND tenant_id=? AND ok=0 AND skipped_busy=0 AND fired_at>=? GROUP BY job_id LIMIT 100`)
    .bind(spaceId, tenantId, since).all<{ job_id: string; at: number }>();
  const jobs = await db.prepare(`SELECT id, enabled, cron_expression, tz, last_run_at, created_at, consecutive_failures, params,
    quiet_hours_start FROM scheduled_jobs WHERE space_id=? AND tenant_id=? LIMIT 200`).bind(spaceId, tenantId).all<{
      id: string; enabled: number; cron_expression: string; tz: string | null; last_run_at: number | null; created_at: string;
      consecutive_failures: number; params: string | null; quiet_hours_start: string | null;
    }>();

  const problems: Problem[] = (failed.results ?? []).map(run => ({
    kind: "run_failed", at: run.at, key: `failed:${run.job_id}:${new Date(run.at).toISOString().slice(0, 10)}`,
  }));
  let stopped = false;
  for (const job of jobs.results ?? []) {
    const last = job.last_run_at ?? Date.parse(job.created_at);
    if (!job.enabled) {
      if (job.consecutive_failures < BROKEN_AFTER) continue;
      stopped = true;
      problems.push({ kind: "schedule_stopped", at: last, key: `stopped:${job.id}:${last}` });
      continue;
    }
    // One-time schedules have no next time to miss; a job with quiet hours may be held back on purpose.
    if (job.quiet_hours_start || job.params?.includes('"_one_shot"') || !Number.isFinite(last)) continue;
    let due: number | null = null;
    try { due = cronDueAtInZone(job.cron_expression, last, now - MISSED_AFTER_MS, job.tz || "UTC"); } catch { /* the sweep records it as a failure */ }
    if (due !== null && due >= linkedAt) problems.push({ kind: "run_missed", at: due, key: `missed:${job.id}:${last}` });
  }
  problems.sort((a, b) => b.at - a.at);
  return { state: stopped ? "stopped" : problems.length ? "needs_attention" : "working", last_good_run: good?.at ?? null, problems };
}

/** Credits the client's Space used in the current calendar month (UTC). */
export async function clientCredits(db: D1Database, tenantId: string, spaceId: string, now: number): Promise<number> {
  const start = `${new Date(now).toISOString().slice(0, 7)}-01`;
  const row = await db.prepare(`SELECT COALESCE(SUM(CASE WHEN charge_micros IS NOT NULL THEN charge_micros / 10000.0 ELSE cost_credits END),0) AS credits
    FROM usage_events WHERE org_id=? AND space_id=? AND recorded_at>=?`).bind(tenantId, spaceId, start).first<{ credits: number }>();
  return Math.round((row?.credits ?? 0) * 10) / 10;
}

const ALERT_TITLE: Record<ProblemKind, string> = {
  run_failed: "a scheduled run failed", run_missed: "a scheduled run did not happen", schedule_stopped: "a schedule stopped after repeated failures",
  limit_near: "80% of the monthly limit is used", limit_reached: "the monthly limit is used up",
};

/** Where this month's use stands against the partner's limit, as a problem to show and tell, or null below 80%. */
export function limitProblem(used: number, cap: number | null, now: number): Problem | null {
  if (!cap || used < cap * 0.8) return null;
  const kind = used >= cap ? "limit_reached" : "limit_near";
  return { kind, at: now, key: `${kind}:${new Date(now).toISOString().slice(0, 7)}:${cap}` };
}

export interface PartnerAlert { title: string; body: string; related_id: string
  /** Set for a client's problem: what the partner's event triggers receive. */
  event?: { project_id?: string; client_id: string; client: string; kind: ProblemKind; at: string };
}

/** Where the partner's own alert email goes: the person who applied, if the address is proven and they still run the
 *  Space. People who signed up in the app are not platform users, so the general owner lookup finds none of them. */
export async function partnerAlertAddress(db: D1Database, tenantId: string, spaceId: string,
  role: (userId: string) => Promise<string | null>): Promise<string | null> {
  const row = await db.prepare(`SELECT p.end_user_id, p.email FROM partner_accounts a
    JOIN product_end_users p ON p.end_user_id=a.applied_by AND p.email IS NOT NULL AND p.email_verified_at IS NOT NULL
      AND p.deleted_at IS NULL AND p.suspended_at IS NULL
    JOIN spaces s ON s.id=a.space_id AND s.tenant_id=a.tenant_id AND s.product_id=p.product_space_id
    WHERE a.space_id=? AND a.tenant_id=? LIMIT 1`).bind(spaceId, tenantId).first<{ end_user_id: string; email: string }>();
  if (!row) return null;
  const held = await role(row.end_user_id);
  return held === "owner" || held === "admin" ? row.email : null;
}

/** Tells each approved partner once about each new problem. `deliver` returns false to have it tried again. */
export async function runPartnerClientAlerts(db: D1Database, now: number,
  deliver: (partner: { tenantId: string; spaceId: string }, alert: PartnerAlert) => Promise<boolean>): Promise<{ checked: number; sent: number }> {
  const links = await db.prepare(`SELECT c.id, c.label, c.partner_project_id, c.partner_space_id, c.partner_tenant_id, c.client_space_id, c.client_tenant_id, c.linked_at, c.cap_credits
    FROM partner_clients c JOIN partner_accounts a ON a.space_id=c.partner_space_id AND a.tenant_id=c.partner_tenant_id AND a.status='approved'
    JOIN spaces s ON s.id=c.partner_space_id AND s.tenant_id=c.partner_tenant_id AND s.status='active'
    WHERE c.status='linked' ORDER BY c.id LIMIT 500`).all<{ id: string; label: string; partner_space_id: string; partner_tenant_id: string;
      client_space_id: string; client_tenant_id: string; linked_at: number; cap_credits: number | null; partner_project_id: string | null }>();
  let sent = 0;
  for (const link of links.results ?? []) {
    try {
      const health = await clientHealth(db, link.client_tenant_id, link.client_space_id, link.linked_at, now);
      const limit = limitProblem(await clientCredits(db, link.client_tenant_id, link.client_space_id, now), link.cap_credits, now);
      for (const problem of limit ? [limit, ...health.problems] : health.problems) {
        const claim = await db.prepare("INSERT OR IGNORE INTO partner_client_alerts (link_id,alert_key,created_at) VALUES (?,?,?)")
          .bind(link.id, problem.key, now).run();
        if (!claim.meta.changes) continue;
        const delivered = await deliver({ tenantId: link.partner_tenant_id, spaceId: link.partner_space_id }, {
          title: `${link.label}: ${ALERT_TITLE[problem.kind]}`,
          body: `${new Date(problem.at).toISOString().slice(0, 16).replace("T", " ")} UTC.`,
          // The key holds the client's job id, which the partner has no use for.
          related_id: `partner-client:${link.id}:${(await sha256(problem.key)).slice(0, 24)}`,
          event: { ...(link.partner_project_id ? { project_id: link.partner_project_id } : {}), client_id: link.id, client: link.label,
            kind: problem.kind, at: new Date(problem.at).toISOString() },
        }).catch(() => false);
        // The client is told about the limit on their own Space too (33.4a).
        if (delivered && problem === limit) await deliver({ tenantId: link.client_tenant_id, spaceId: link.client_space_id }, {
          title: problem.kind === "limit_reached" ? "This month's limit from your partner is used up" : "80% of this month's limit from your partner is used",
          body: "Bots stop when it is used up. It starts again on the 1st, or your partner can raise it.",
          related_id: `partner-limit:${link.id}:${problem.key}`,
        }).catch(() => false);
        if (delivered) sent++;
        else await db.prepare("DELETE FROM partner_client_alerts WHERE link_id=? AND alert_key=?").bind(link.id, problem.key).run();
      }
    } catch (error) {
      console.warn(JSON.stringify({ event: "partner_client_alert_failed", link_id: link.id, reason: errorLabel(error) }));
    }
  }
  return { checked: links.results?.length ?? 0, sent };
}

type Env = { PLATFORM_DB: D1Database };

async function sha256(value: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))]
    .map(byte => byte.toString(16).padStart(2, "0")).join("");
}

export function registerPartnerClientRoutes<T extends Env>(app: Hono<{ Bindings: T }>, options: {
  adminSpace(c: Context<{ Bindings: T }>, spaceId: string): Promise<{ tenantId: string } | null>;
}): void {
  const clients = "/spaces/:spaceId/partner-clients";
  const links = "/spaces/:spaceId/partner-links";
  const userId = (c: Context<{ Bindings: T }>) => c.req.header("x-naelao-user-id") ?? "";
  const admin = async (c: Context<{ Bindings: T }>) => {
    const spaceId = c.req.param("spaceId")!;
    const space = await options.adminSpace(c, spaceId);
    return space ? { spaceId, tenantId: space.tenantId } : null;
  };
  const approved = (db: D1Database, space: { spaceId: string; tenantId: string }) => db.prepare(
    "SELECT name FROM partner_accounts WHERE space_id=? AND tenant_id=? AND status='approved'").bind(space.spaceId, space.tenantId).first<{ name: string }>();

  app.post(clients, async c => {
    const space = await admin(c);
    if (!space) return c.json({ error_code: "space_admin_required" }, 403);
    if (!await approved(c.env.PLATFORM_DB, space)) return c.json({ error_code: "partner_not_approved" }, 403);
    const body = await c.req.json<{ label?: unknown; project_id?: unknown }>().catch(() => ({} as { label?: unknown; project_id?: unknown }));
    const label = typeof body.label === "string" ? body.label.trim() : "";
    if (!label || label.length > 60) return c.json({ error_code: "partner_client_label_invalid" }, 400);
    const projectId = typeof body.project_id === "string" && /^[A-Za-z0-9._:-]{1,160}$/.test(body.project_id) ? body.project_id : null;
    const now = Date.now();
    const count = await c.env.PLATFORM_DB.prepare(`SELECT COUNT(*) AS n FROM partner_clients WHERE partner_space_id=?
      AND (status='linked' OR (status='invited' AND created_at>?))`).bind(space.spaceId, now - INVITE_LIFE_MS).first<{ n: number }>();
    if ((count?.n ?? 0) >= MAX_CLIENTS) return c.json({ error_code: "partner_client_limit" }, 409);
    const id = `pcl_${crypto.randomUUID().replaceAll("-", "")}`;
    const code = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18)))).replaceAll("+", "-").replaceAll("/", "_");
    await c.env.PLATFORM_DB.prepare(`INSERT INTO partner_clients (id,partner_space_id,partner_tenant_id,label,code_sha256,created_by,created_at,partner_project_id)
      VALUES (?,?,?,?,?,?,?,?)`).bind(id, space.spaceId, space.tenantId, label, await sha256(code), userId(c), now, projectId).run();
    return c.json({ id, code }, 201);
  });

  app.get(clients, async c => {
    const space = await admin(c);
    if (!space) return c.json({ error_code: "space_admin_required" }, 403);
    if (!await approved(c.env.PLATFORM_DB, space)) return c.json({ error_code: "partner_not_approved" }, 403);
    const now = Date.now();
    const rows = await c.env.PLATFORM_DB.prepare(`SELECT id, label, status, client_space_id, client_tenant_id, linked_at, cap_credits FROM partner_clients
      WHERE partner_space_id=? AND partner_tenant_id=? AND (status='linked' OR (status='invited' AND created_at>?))
      ORDER BY label LIMIT ?`).bind(space.spaceId, space.tenantId, now - INVITE_LIFE_MS, MAX_CLIENTS)
      .all<{ id: string; label: string; status: string; client_space_id: string | null; client_tenant_id: string | null; linked_at: number | null; cap_credits: number | null }>();
    const list = await Promise.all((rows.results ?? []).map(async row => {
      if (row.status !== "linked") return { id: row.id, label: row.label, state: "invited" };
      const health = await clientHealth(c.env.PLATFORM_DB, row.client_tenant_id!, row.client_space_id!, row.linked_at!, now);
      const used = await clientCredits(c.env.PLATFORM_DB, row.client_tenant_id!, row.client_space_id!, now);
      const limit = limitProblem(used, row.cap_credits, now);
      const problems = limit ? [limit, ...health.problems] : health.problems;
      return { id: row.id, label: row.label, last_good_run: health.last_good_run, credits_this_month: used, cap_credits: row.cap_credits,
        state: limit?.kind === "limit_reached" ? "stopped" : limit && health.state === "working" ? "needs_attention" : health.state,
        problems: problems.slice(0, 10).map(({ kind, at }) => ({ kind, at })) };
    }));
    return c.json({ clients: list });
  });

  app.put(`${clients}/:linkId/limit`, async c => {
    const space = await admin(c);
    if (!space) return c.json({ error_code: "space_admin_required" }, 403);
    if (!await approved(c.env.PLATFORM_DB, space)) return c.json({ error_code: "partner_not_approved" }, 403);
    const { credits } = await c.req.json<{ credits?: unknown }>().catch(() => ({} as { credits?: unknown }));
    if (credits !== null && !(Number.isSafeInteger(credits) && (credits as number) > 0 && (credits as number) <= 10_000_000))
      return c.json({ error_code: "partner_client_limit_invalid" }, 400);
    const saved = await c.env.PLATFORM_DB.prepare("UPDATE partner_clients SET cap_credits=? WHERE id=? AND partner_space_id=? AND partner_tenant_id=? AND status='linked'")
      .bind(credits, c.req.param("linkId"), space.spaceId, space.tenantId).run();
    return saved.meta.changes ? c.json({ cap_credits: credits }) : c.json({ error_code: "not_found" }, 404);
  });

  app.delete(`${clients}/:linkId`, async c => {
    const space = await admin(c);
    if (!space) return c.json({ error_code: "space_admin_required" }, 403);
    const ended = await c.env.PLATFORM_DB.prepare("UPDATE partner_clients SET status='ended' WHERE id=? AND partner_space_id=? AND partner_tenant_id=? AND status!='ended'")
      .bind(c.req.param("linkId"), space.spaceId, space.tenantId).run();
    return ended.meta.changes ? c.json({ status: "ended" }) : c.json({ error_code: "not_found" }, 404);
  });

  // The client's side. Without `confirm` it only shows who is asking and what they would see.
  app.post(links, async c => {
    const space = await admin(c);
    if (!space) return c.json({ error_code: "space_admin_required" }, 403);
    const body = await c.req.json<{ code?: unknown; confirm?: unknown }>().catch(() => ({} as { code?: unknown; confirm?: unknown }));
    if (typeof body.code !== "string" || body.code.length > 100) return c.json({ error_code: "partner_invite_invalid" }, 404);
    const now = Date.now();
    const invite = await c.env.PLATFORM_DB.prepare(`SELECT c.id, c.partner_space_id, a.name FROM partner_clients c
      JOIN partner_accounts a ON a.space_id=c.partner_space_id AND a.tenant_id=c.partner_tenant_id AND a.status='approved'
      WHERE c.code_sha256=? AND c.status='invited' AND c.created_at>?`).bind(await sha256(body.code), now - INVITE_LIFE_MS)
      .first<{ id: string; partner_space_id: string; name: string }>();
    if (!invite || invite.partner_space_id === space.spaceId) return c.json({ error_code: "partner_invite_invalid" }, 404);
    if (body.confirm !== true) return c.json({ partner: invite.name, shares: SHARED_WITH_PARTNER });
    const linked = await c.env.PLATFORM_DB.prepare(`UPDATE OR IGNORE partner_clients SET status='linked', client_space_id=?, client_tenant_id=?, linked_by=?, linked_at=?
      WHERE id=? AND status='invited'`).bind(space.spaceId, space.tenantId, userId(c), now, invite.id).run();
    return linked.meta.changes ? c.json({ id: invite.id, partner: invite.name }, 201) : c.json({ error_code: "partner_already_linked" }, 409);
  });

  app.get(links, async c => {
    const space = await admin(c);
    if (!space) return c.json({ error_code: "space_admin_required" }, 403);
    const rows = await c.env.PLATFORM_DB.prepare(`SELECT c.id, a.name AS partner, c.linked_at, c.cap_credits FROM partner_clients c
      JOIN partner_accounts a ON a.space_id=c.partner_space_id AND a.tenant_id=c.partner_tenant_id
      WHERE c.client_space_id=? AND c.client_tenant_id=? AND c.status='linked' ORDER BY c.linked_at`).bind(space.spaceId, space.tenantId).all();
    return c.json({ partners: rows.results ?? [], shares: SHARED_WITH_PARTNER });
  });

  app.delete(`${links}/:linkId`, async c => {
    const space = await admin(c);
    if (!space) return c.json({ error_code: "space_admin_required" }, 403);
    const ended = await c.env.PLATFORM_DB.prepare("UPDATE partner_clients SET status='ended' WHERE id=? AND client_space_id=? AND client_tenant_id=? AND status='linked'")
      .bind(c.req.param("linkId"), space.spaceId, space.tenantId).run();
    return ended.meta.changes ? c.json({ status: "ended" }) : c.json({ error_code: "not_found" }, 404);
  });
}
