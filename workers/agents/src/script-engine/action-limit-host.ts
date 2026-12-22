// D14.M1.4: reads a Space's typed limits and answers the action gate. Messages that are let through are counted
// by a key of run, action and input, so a resumed or retried step is not counted again.
import { checkActionLimits, type StructuredLimits } from "@naelao/security";

export interface ActionLimitRequest { name: string; params: Record<string, unknown>; shellWords?: readonly string[]; record: boolean }
export type ActionLimitVerdict = { allowed: true } | { allowed: false; code: string };

export function createActionLimitCheck(input: { db: D1Database | undefined; tenantId: string; spaceId: string; runKey: () => string; now?: () => number }) {
  return async (request: ActionLimitRequest): Promise<ActionLimitVerdict> => {
    const { db, spaceId, tenantId } = input;
    if (!db) return { allowed: true };
    const nowMs = (input.now ?? Date.now)();
    let limits: StructuredLimits;
    try {
      const row = await db.prepare("SELECT limits_json FROM space_action_limits WHERE space_id = ? AND tenant_id = ?")
        .bind(spaceId, tenantId).first<{ limits_json: string }>();
      if (!row) return { allowed: true };
      limits = JSON.parse(row.limits_json) as StructuredLimits;
    } catch {
      // Unknown limits: money and messages are refused, everything else runs.
      const strict = checkActionLimits({ maxAmountMinor: 0, recipientAllowlist: [] }, { ...request, nowMs });
      return strict.allowed ? { allowed: true } : { allowed: false, code: "limits_unavailable" };
    }
    const day = new Date(nowMs).toISOString().slice(0, 10);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([input.runKey(), request.name, request.params])));
    const actionKey = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const messagesToday = limits.maxMessagesPerDay === undefined ? 0 : (await db.prepare(
      "SELECT COUNT(*) AS count FROM space_message_counts WHERE space_id = ? AND day = ? AND action_key != ?")
      .bind(spaceId, day, actionKey).first<{ count: number }>())?.count ?? 0;
    const verdict = checkActionLimits(limits, { ...request, messagesToday, nowMs });
    if (!verdict.allowed) return verdict;
    if (verdict.kind === "message" && limits.maxMessagesPerDay !== undefined && request.record) {
      await db.prepare("INSERT OR IGNORE INTO space_message_counts (space_id, day, action_key) VALUES (?, ?, ?)").bind(spaceId, day, actionKey).run();
    }
    return { allowed: true };
  };
}
