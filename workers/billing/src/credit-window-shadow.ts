import { evaluateCreditWindow, MICROS_PER_CREDIT, type CreditWindow } from "@naelao/billing-core";

type PlanWindowProjection = {
  plan: null | {
    cycle_start: string;
    cycle_end: string;
    included_credits: number;
    window_credits: { per5h: number; perDay: number; perWeek: number };
  };
};

const utcMidnight = (now: Date): string => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();

/** Non-blocking B7 shadow calculation. It never changes the reservation decision. */
export async function evaluatePlanCreditWindowShadow(
  db: D1Database,
  orgId: string,
  spaceId: string,
  reservationId: string,
  runId: string,
  requestedMicros: number,
  projection: PlanWindowProjection,
  now = new Date(),
): Promise<Array<{ window: CreditWindow; allowed: boolean; used: number; requested: number; limit: number; resetsAt: string | null }>> {
  const plan = projection.plan;
  if (!plan || !Number.isSafeInteger(requestedMicros) || requestedMicros < 0) return [];
  const cycleEnd = new Date(plan.cycle_end);
  if (!Number.isFinite(Date.parse(plan.cycle_start)) || !Number.isFinite(cycleEnd.getTime())
    || !Number.isSafeInteger(plan.included_credits) || plan.included_credits < 1) return [];

  const definitions: Array<{ window: CreditWindow; start: string; seconds: number; limitCredits: number; resetsAt: string }> = [
    { window: "5h", start: new Date(now.getTime() - 5 * 60 * 60_000).toISOString(), limitCredits: plan.window_credits.per5h,
      seconds: 5 * 60 * 60, resetsAt: "" },
    { window: "day", start: utcMidnight(now), limitCredits: plan.window_credits.perDay,
      seconds: 0, resetsAt: new Date(Date.parse(utcMidnight(now)) + 86_400_000).toISOString() },
    { window: "week", start: new Date(now.getTime() - 7 * 86_400_000).toISOString(), limitCredits: plan.window_credits.perWeek,
      seconds: 7 * 86_400, resetsAt: "" },
  ];
  const decisions = [];
  for (const definition of definitions) {
    if (!Number.isSafeInteger(definition.limitCredits) || definition.limitCredits < 1) continue;
    const usage = await db.prepare(`SELECT amount,occurred_at,expires_at FROM (
        SELECT charge_micros AS amount,recorded_at AS occurred_at,NULL AS expires_at FROM usage_events
          WHERE org_id=? AND space_id=? AND payer_kind='plan_quota' AND charge_micros IS NOT NULL
        UNION ALL
        SELECT max_charge_micros AS amount,created_at AS occurred_at,expires_at FROM llm_token_reservations
          WHERE org_id=? AND space_id=? AND status='held' AND max_charge_micros IS NOT NULL
            AND julianday(expires_at)>julianday(?)
      ) WHERE julianday(occurred_at)>=julianday(?)`).bind(orgId, spaceId, orgId, spaceId, now.toISOString(), definition.start)
      .all<{ amount: number; occurred_at: string; expires_at: string | null }>();
    const nowMs = now.getTime();
    const contributions = (usage.results ?? []).flatMap((row) => {
      const amount = Number(row.amount), occurred = Date.parse(row.occurred_at);
      if (!Number.isSafeInteger(amount) || amount < 0 || !Number.isFinite(occurred)) return [];
      const windowEnd = definition.seconds ? occurred + definition.seconds * 1000 : Date.parse(definition.resetsAt);
      const holdEnd = row.expires_at ? Date.parse(row.expires_at) : windowEnd;
      const endsAt = Math.min(windowEnd, holdEnd);
      return endsAt > nowMs ? [{ amount, endsAt }] : [];
    }).sort((a, b) => a.endsAt - b.endsAt);
    const used = contributions.reduce((sum, row) => sum + row.amount, 0);
    let resetsAt: string | null = definition.resetsAt || null;
    if (definition.seconds && used + requestedMicros > definition.limitCredits * MICROS_PER_CREDIT) {
      let afterExpiry = used;
      resetsAt = null;
      for (const row of contributions) {
        afterExpiry -= row.amount;
        if (afterExpiry + requestedMicros <= definition.limitCredits * MICROS_PER_CREDIT) {
          resetsAt = new Date(row.endsAt).toISOString();
          break;
        }
      }
    }
    const decision = evaluateCreditWindow({ window: definition.window, usedAllowanceMicros: used,
      requestedAllowanceMicros: requestedMicros, limitMicros: definition.limitCredits * MICROS_PER_CREDIT,
      resetsAt });
    decisions.push({ window: decision.window, allowed: decision.allowed, used, requested: requestedMicros,
      limit: decision.limitMicros, resetsAt });
  }
  const refused = decisions.filter((decision) => !decision.allowed);
  await db.prepare(`INSERT OR IGNORE INTO billing_shadow_decisions
    (id,org_id,space_id,reservation_id,run_id,decision_set_json,would_refuse,evaluated_at)
    VALUES(?,?,?,?,?,?,?,?)`).bind(`plan-window:${orgId}:${spaceId}:${reservationId}`, orgId, spaceId, reservationId, runId,
    JSON.stringify(decisions), refused.length > 0 ? 1 : 0, now.toISOString()).run();
  if (refused.length) console.warn(JSON.stringify({ event: "plan_credit_window_shadow", tenant_id: orgId, space_id: spaceId,
    run_id: runId, mode: "shadow", would_refuse: refused }));
  return decisions;
}
