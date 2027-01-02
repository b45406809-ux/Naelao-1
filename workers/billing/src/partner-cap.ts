/**
 * Part 33 (33.4a): a partner's monthly limit on one client's Space, agreed when the client accepted the partner.
 * It sits beside the plan's own limits and applies even where extra usage is on. Model calls stop at the limit.
 * Off unless PARTNER_RELEASES_ENABLED is "true".
 */
import { UNPRICED_TOKEN_MICROS } from "./quota.js";

const CAPS = `SELECT pc.cap_credits * 10000 AS cap FROM partner_clients pc
  JOIN partner_accounts pa ON pa.space_id = pc.partner_space_id AND pa.tenant_id = pc.partner_tenant_id AND pa.status = 'approved'
  WHERE pc.client_space_id = ? AND pc.client_tenant_id = ? AND pc.status = 'linked' AND pc.cap_credits IS NOT NULL`;
/** This calendar month's spend plus what running calls hold, in millionths of a dollar. Binds: org, space, three times. */
const USED = `(SELECT COALESCE(SUM(CASE WHEN charge_micros IS NOT NULL THEN charge_micros ELSE cost_credits * 10000 END),0) FROM usage_events
    WHERE org_id = ? AND space_id = ? AND recorded_at >= strftime('%Y-%m-01','now'))
  + (SELECT COALESCE(SUM(COALESCE(hold_micros, max_charge_micros, estimated_tokens * ${UNPRICED_TOKEN_MICROS})),0) FROM llm_token_reservations
    WHERE org_id = ? AND space_id = ? AND status = 'held' AND julianday(expires_at) > julianday('now'))
  + (SELECT COALESCE(SUM(max_credits * 100),0) FROM decision_call_reservations
    WHERE org_id = ? AND space_id = ? AND status IN ('held','uncertain') AND created_at >= strftime('%Y-%m-01','now'))`;

/** Added to a reservation's own condition, so two calls at once cannot both take the last of it. */
export function partnerCapAdmission(enabled: boolean, orgId: string, spaceId: string, requestMicros: number): { predicate: string; bindings: Array<string | number> } {
  if (!enabled) return { predicate: "1=1", bindings: [] };
  return {
    predicate: `NOT EXISTS (SELECT 1 FROM (${CAPS}) WHERE cap < ${USED} + ?)`,
    bindings: [spaceId, orgId, orgId, spaceId, orgId, spaceId, orgId, spaceId, requestMicros],
  };
}

/** The refusal to show when the partner's limit is what stopped a call. */
export async function partnerCapRefusal(db: D1Database, enabled: boolean, orgId: string, spaceId: string, requestMicros: number) {
  if (!enabled) return null;
  const row = await db.prepare(`SELECT MIN(cap) AS cap, ${USED} AS used FROM (${CAPS})`)
    .bind(orgId, spaceId, orgId, spaceId, orgId, spaceId, spaceId, orgId).first<{ cap: number | null; used: number }>();
  if (row?.cap == null || row.used + requestMicros <= row.cap) return null;
  const next = new Date(); next.setUTCMonth(next.getUTCMonth() + 1, 1); next.setUTCHours(0, 0, 0, 0);
  return {
    error_code: "quota_exceeded", message: "The monthly limit your partner set for this Space is used up", window: "month", unit: "credits",
    used: Math.ceil(row.used / 10_000), limit: row.cap / 10_000, resets_at: next.toISOString(),
  };
}
