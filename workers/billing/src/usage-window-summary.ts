export type UsageWindowName = "5h" | "day" | "week" | "cycle";
export type UsageWindowStatus = "available" | "partial" | "unavailable";

export interface UsageWindowProjection {
  plan: null | {
    cycle_start: string;
    cycle_end: string;
    included_credits: number;
    window_credits: { per5h: number; perDay: number; perWeek: number };
  };
}

export interface UsageWindowSummary {
  as_of: string;
  windows: Array<{
    window: UsageWindowName;
    status: UsageWindowStatus;
    used_micros: number | null;
    held_micros: number | null;
    limit_micros: number | null;
    resets_at: string | null;
    reason?: "plan_unavailable" | "usage_data_unavailable" | "cycle_source_attribution_unavailable";
  }>;
}

interface Contribution { amount: number | null; occurred_at: string; expires_at: string | null; price_status: string | null; is_hold: number }

const MICROS_PER_CREDIT = 10_000;
const UTC_DAY_MS = 86_400_000;
const parseInstant = (value: string): number => {
  const normalized = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
  return Date.parse(normalized);
};

function unavailableWindows(asOf: string, reason: "plan_unavailable" | "usage_data_unavailable" | "cycle_source_attribution_unavailable"): UsageWindowSummary {
  return { as_of: asOf, windows: (["5h", "day", "week", "cycle"] as const).map((window) => ({
    window, status: "unavailable", used_micros: null, held_micros: null, limit_micros: null, resets_at: null, reason,
  })) };
}

/** Read existing plan-funded charges and active reservation ceilings. This never reserves, settles, or debits. */
export async function readUsageWindowSummary(
  db: D1Database,
  orgId: string,
  spaceId: string,
  projection: UsageWindowProjection | null,
  now = new Date(),
): Promise<UsageWindowSummary> {
  const asOf = now.toISOString();
  const plan = projection?.plan ?? null;
  const validPlan = plan !== null
    && Number.isFinite(Date.parse(plan.cycle_start)) && Number.isFinite(Date.parse(plan.cycle_end))
    && plan.cycle_start < plan.cycle_end
    && Number.isSafeInteger(plan.included_credits) && plan.included_credits > 0;
  const windowDefinitions = [
    { window: "5h" as const, durationMs: 5 * 60 * 60_000, limitCredits: validPlan ? plan.window_credits.per5h : null },
    { window: "day" as const, durationMs: null, limitCredits: validPlan ? plan.window_credits.perDay : null },
    { window: "week" as const, durationMs: 7 * UTC_DAY_MS, limitCredits: validPlan ? plan.window_credits.perWeek : null },
  ];
  if (validPlan && windowDefinitions.some(({ limitCredits }) => !Number.isSafeInteger(limitCredits) || limitCredits! < 1)) {
    return unavailableWindows(asOf, "plan_unavailable");
  }

  const oldest = now.getTime() - 7 * UTC_DAY_MS;
  let rows: Contribution[];
  try {
    const result = await db.prepare(`SELECT amount,occurred_at,expires_at,price_status,is_hold FROM (
        SELECT charge_micros AS amount,recorded_at AS occurred_at,NULL AS expires_at,price_status,0 AS is_hold FROM usage_events
          WHERE org_id=? AND space_id=? AND payer_kind='plan_quota' AND recorded_at>=?
        UNION ALL
        SELECT max_charge_micros AS amount,created_at AS occurred_at,expires_at,NULL AS price_status,1 AS is_hold FROM llm_token_reservations
          WHERE org_id=? AND space_id=? AND status='held'
            AND julianday(expires_at)>julianday(?) AND created_at>=?
        UNION ALL
        SELECT max_credits * ${MICROS_PER_CREDIT} AS amount,created_at AS occurred_at,NULL AS expires_at,NULL AS price_status,1 AS is_hold
          FROM decision_call_reservations WHERE org_id=? AND space_id=? AND status IN ('held','uncertain') AND created_at>=?
        UNION ALL
        SELECT credits * ${MICROS_PER_CREDIT} AS amount,created_at AS occurred_at,expires_at,NULL AS price_status,1 AS is_hold
          FROM workflow_budget_reservations WHERE org_id=? AND space_id=? AND status='held'
            AND julianday(expires_at)>julianday(?) AND created_at>=?
        UNION ALL
        SELECT credits * ${MICROS_PER_CREDIT} AS amount,created_at AS occurred_at,expires_at,NULL AS price_status,1 AS is_hold
          FROM managed_service_credit_reservations WHERE org_id=? AND space_id=? AND status IN ('held','uncertain')
            AND (expires_at IS NULL OR julianday(expires_at)>julianday(?)) AND created_at>=?
      )`).bind(orgId, spaceId, new Date(oldest).toISOString(), orgId, spaceId, asOf, new Date(oldest).toISOString(),
        orgId, spaceId, new Date(oldest).toISOString(), orgId, spaceId, asOf, new Date(oldest).toISOString(),
        orgId, spaceId, asOf, new Date(oldest).toISOString())
      .all<Contribution>();
    rows = result.results ?? [];
  } catch {
    return unavailableWindows(asOf, "usage_data_unavailable");
  }

  const summary: UsageWindowSummary["windows"] = [];
  for (const definition of windowDefinitions) {
    const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const start = definition.window === "day" ? dayStart : now.getTime() - definition.durationMs!;
    const dayEnd = dayStart + UTC_DAY_MS;
    const contributions: Array<{ amount: number; held: boolean; endsAt: number }> = [];
    for (const row of rows) {
      const occurred = parseInstant(row.occurred_at);
      if (!Number.isFinite(occurred)) return unavailableWindows(asOf, "usage_data_unavailable");
      if (occurred < start || occurred > now.getTime()) continue;
      const held = Number(row.is_hold) === 1;
      const naturalExpiry = definition.window === "day" ? dayEnd : occurred + definition.durationMs!;
      const holdExpiry = held && row.expires_at !== null ? parseInstant(row.expires_at) : naturalExpiry;
      if (!Number.isFinite(holdExpiry)) return unavailableWindows(asOf, "usage_data_unavailable");
      const endsAt = Math.min(naturalExpiry, holdExpiry);
      if (endsAt <= now.getTime()) continue;
      const amount = Number(row.amount);
      if (row.amount === null || !Number.isSafeInteger(amount) || amount < 0 || (!held && row.price_status !== "priced")) {
        return unavailableWindows(asOf, "usage_data_unavailable");
      }
      contributions.push({ amount, held, endsAt });
    }
    contributions.sort((a, b) => a.endsAt - b.endsAt);
    const used = contributions.reduce((sum, row) => sum + row.amount, 0);
    const held = contributions.reduce((sum, row) => sum + (row.held ? row.amount : 0), 0);
    if (!Number.isSafeInteger(used) || !Number.isSafeInteger(held)) return unavailableWindows(asOf, "usage_data_unavailable");
    const limitCredits = definition.limitCredits;
    const limitMicros = limitCredits === null ? null : limitCredits * MICROS_PER_CREDIT;
    const nextExpiry = contributions[0]?.endsAt;
    const resetsAt = nextExpiry !== undefined
      ? new Date(nextExpiry).toISOString()
      : definition.window === "day" ? new Date(dayEnd).toISOString() : null;
    summary.push({ window: definition.window, status: limitMicros === null ? "partial" : "available",
      used_micros: used, held_micros: held, limit_micros: limitMicros, resets_at: resetsAt,
      ...(limitMicros === null ? { reason: "plan_unavailable" as const } : {}) });
  }
  summary.push({ window: "cycle", status: "unavailable", used_micros: null, held_micros: null,
    limit_micros: null, resets_at: null, reason: "cycle_source_attribution_unavailable" });
  return { as_of: asOf, windows: summary };
}
