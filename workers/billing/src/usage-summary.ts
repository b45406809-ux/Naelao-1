// B3: read-only Space usage summary built from usage_events. Records only; no money moves.
// Scope: strictly org_id (tenant) AND space_id. usage_events has no per-row input/output token columns
// (only `quantity` + unit), so by_model reports `tokens` = SUM(quantity) for token-unit rows.
// Events recorded without a space_id are not attributable to a Space and are excluded.
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { readUsageWindowSummary, type UsageWindowProjection } from "./usage-window-summary.js";
import { traced } from "../../../packages/tracing/src/index.js";

export const USAGE_MAX_DAYS = 93;

export type UsageCategory = "models" | "compute" | "workflows" | "phone" | "transcription" | "storage" | "other";

export function usageCategory(eventType: string): UsageCategory {
  const t = eventType.toLowerCase();
  if (t === "llm_tokens" || t === "project_llm_tokens" || t === "llm_tokens_byok") return "models";
  if (t === "infra_credits" || t.startsWith("container")) return "compute";
  if (t.startsWith("workflow")) return "workflows";
  if (t.startsWith("telnyx") || t.startsWith("sms") || t.startsWith("call")) return "phone";
  if (t === "stt_seconds") return "transcription";
  if (t.startsWith("storage_bytes")) return "storage";
  return "other";
}

interface Row { event_type: string; model_id: string | null; payer_kind: string | null; project_id?: string | null; chat_id?: string | null;
  payer_id?: string | null; day: string; quantity: number; cost_credits: number; events: number; unpriced_events?: number }
type UsageMetric = { cost_credits: number; events: number; unpriced_events: number };

export interface UsageSummary {
  tenant_id: string; space_id: string;
  period: { from: string; to: string };
  totals: { cost_credits: number; events: number; unpriced_events: number };
  by_category: Record<string, UsageMetric>;
  by_model: Array<{ model_id: string; tokens: number; cost_credits: number; events: number; unpriced_events: number; byok?: true }>;
  /** Usage the Space paid with its own OpenRouter key: listed, never charged. */
  byok: { tokens: number; events: number };
  by_day: Record<string, number>;
  by_payer_kind: Record<string, UsageMetric>;
  by_payer_id: Record<string, UsageMetric>;
  by_project: Record<string, UsageMetric>;
  by_chat: Record<string, UsageMetric>;
  truncated: boolean;
}

export function aggregateUsage(rows: Row[], base: { tenant_id: string; space_id: string; from: string; to: string; truncated?: boolean }): UsageSummary {
  const out: UsageSummary = { tenant_id: base.tenant_id, space_id: base.space_id, period: { from: base.from, to: base.to },
    totals: { cost_credits: 0, events: 0, unpriced_events: 0 }, by_category: {}, by_model: [], by_day: {}, by_payer_kind: {},
    by_payer_id: {}, by_project: {}, by_chat: {}, byok: { tokens: 0, events: 0 }, truncated: base.truncated ?? false };
  const models = new Map<string, Omit<UsageSummary["by_model"][number], "model_id">>();
  for (const r of rows) {
    const cost = Number(r.cost_credits) || 0, events = Number(r.events) || 0;
    const unpricedEvents = Number(r.unpriced_events) || 0;
    out.totals.cost_credits += cost; out.totals.events += events; out.totals.unpriced_events += unpricedEvents;
    const cat = usageCategory(r.event_type);
    const ownKey = r.event_type === "llm_tokens_byok";
    if (ownKey) { out.byok.tokens += Number(r.quantity) || 0; out.byok.events += events; }
    const c = out.by_category[cat] ??= { cost_credits: 0, events: 0, unpriced_events: 0 }; c.cost_credits += cost; c.events += events; c.unpriced_events += unpricedEvents;
    const p = out.by_payer_kind[ownKey ? "byok" : r.payer_kind ?? "unknown"] ??= { cost_credits: 0, events: 0, unpriced_events: 0 }; p.cost_credits += cost; p.events += events; p.unpriced_events += unpricedEvents;
    for (const [dimension, value] of [[out.by_project, r.project_id], [out.by_chat, r.chat_id], [out.by_payer_id, r.payer_id]] as const) {
      if (!value) continue;
      const metric = dimension[value] ??= { cost_credits: 0, events: 0, unpriced_events: 0 };
      metric.cost_credits += cost; metric.events += events; metric.unpriced_events += unpricedEvents;
    }
    out.by_day[r.day] = (out.by_day[r.day] ?? 0) + cost;
    if (cat === "models" && r.model_id) {
      const key = JSON.stringify([r.model_id, ownKey]);
      const m = models.get(key) ?? { tokens: 0, cost_credits: 0, events: 0, unpriced_events: 0, ...(ownKey ? { byok: true as const } : {}) };
      m.tokens += Number(r.quantity) || 0; m.cost_credits += cost; m.events += events; m.unpriced_events += unpricedEvents; models.set(key, m);
    }
  }
  out.by_model = [...models].map(([key, v]) => ({ model_id: (JSON.parse(key) as [string])[0], ...v })).sort((a, b) => b.cost_credits - a.cost_credits || b.tokens - a.tokens).slice(0, 50);
  return out;
}

const ISO = /^\d{4}-\d{2}-\d{2}(?:[T ][0-9:.]+Z?)?$/;
const toSql = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");
// recorded_at holds both SQLite `YYYY-MM-DD HH:MM:SS` defaults and ISO `YYYY-MM-DDTHH:MM:SS.sssZ` writes.
// Text comparison across the two formats drops same-day ISO rows (`T` sorts after a space), so the
// day-prefix bounds keep the index range and julianday() applies the exact instant to both formats.
const utcDay = (d: Date) => d.toISOString().slice(0, 10);

// Minimal structural context so tests and Hono share the handler.
interface Ctx { env: { PLATFORM_DB: D1Database; PLATFORM_SECRET?: string; SPACES_WORKER?: Fetcher };
  req: { header(n: string): string | undefined; query(n: string): string | undefined }; json(body: unknown, status?: number): Response }

export async function usageSummaryHandler(c: Ctx): Promise<Response> {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  const q = c.req.query("tenant_id");
  const spaceId = c.req.query("space_id") ?? "";
  // The HMAC-bound tenant header is authoritative; a differing tenant_id query param is refused.
  if (!tenantId || (q && q !== tenantId) || !spaceId || spaceId.length > 160) return c.json({ error_code: "bad_request" }, 400);
  const toRaw = c.req.query("to"), fromRaw = c.req.query("from");
  if ((toRaw && !ISO.test(toRaw)) || (fromRaw && !ISO.test(fromRaw))) return c.json({ error_code: "bad_request" }, 400);
  const to = toRaw ? new Date(toRaw.includes("T") || toRaw.length > 10 ? toRaw : `${toRaw}T23:59:59Z`) : new Date();
  const from = fromRaw ? new Date(fromRaw.length > 10 ? fromRaw : `${fromRaw}T00:00:00Z`) : new Date(to.getTime() - 30 * 86_400_000);
  if (Number.isNaN(to.getTime()) || Number.isNaN(from.getTime()) || from >= to) return c.json({ error_code: "bad_request" }, 400);
  if (to.getTime() - from.getTime() > USAGE_MAX_DAYS * 86_400_000) return c.json({ error_code: "range_too_large", max_days: USAGE_MAX_DAYS }, 400);
  const result = await c.env.PLATFORM_DB.prepare(`SELECT event_type, model_id, payer_kind, project_id, chat_id, payer_id, substr(recorded_at,1,10) AS day,
      COALESCE(SUM(quantity),0) AS quantity,
      COALESCE(SUM(CASE WHEN charge_micros IS NOT NULL THEN charge_micros / 10000.0 ELSE cost_credits END),0) AS cost_credits, COUNT(*) AS events,
      COALESCE(SUM(CASE WHEN price_status IN ('unpriced','missing') OR (price_status IS NULL AND charge_micros IS NULL AND cost_credits IS NULL) THEN 1 ELSE 0 END),0) AS unpriced_events
    FROM usage_events WHERE org_id=? AND space_id=? AND recorded_at>=? AND recorded_at<?
      AND julianday(recorded_at)>=julianday(?) AND julianday(recorded_at)<julianday(?)
    GROUP BY event_type, model_id, payer_kind, project_id, chat_id, payer_id, substr(recorded_at,1,10) LIMIT 5001`)
    .bind(tenantId, spaceId, utcDay(from), utcDay(new Date(to.getTime() + 86_400_000)), toSql(from), toSql(to)).all<Row>();
  const rows = result.results ?? [];
  let projection: UsageWindowProjection | null = null;
  if (c.env.SPACES_WORKER && c.env.PLATFORM_SECRET) {
    try {
      const response = await traced(c.env.SPACES_WORKER).fetch(await signInternalRequest(new Request(`http://spaces-worker/spaces/${encodeURIComponent(spaceId)}/plan`, {
        headers: { "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": await mintInternalToken(c.env.PLATFORM_SECRET, tenantId) },
      }), c.env.PLATFORM_SECRET));
      if (response.ok) projection = await response.json<UsageWindowProjection>();
    } catch { /* plan data is optional for the read-only summary; values stay explicitly unavailable */ }
  }
  const windowUsage = await readUsageWindowSummary(c.env.PLATFORM_DB, tenantId, spaceId, projection);
  return c.json({ ...aggregateUsage(rows.slice(0, 5000), { tenant_id: tenantId, space_id: spaceId, from: from.toISOString(), to: to.toISOString(),
    truncated: rows.length > 5000 }), window_usage: windowUsage });
}
