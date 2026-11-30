// Plan endpoints (Space plan, quote, change) and the plan preview of a settings save. Kept separate from api.ts.
// Shapes follow workers/spaces/src/routes/space-plan.ts. Plan ids are arbitrary strings, never assume A-D.
import { ApiError, apiFetch, type SessionCredentials } from "./api";
import type { PlanCapacityDto, PlanOfferDto, PlanQuoteDto, PlanViolationDto } from "./plan-format";

export interface SpacePlanDto {
  class_id: string;
  class_name: string;
  level: string;
  name: string;
  status: "trial" | "active";
  markup_pct: number;
  cycle_start: string;
  cycle_end: string;
  pending_downgrade_to: string | null;
  retail_monthly_usd: number;
  included_credits: number;
  window_credits: { per5h: number; perDay: number; perWeek: number };
  capacity: PlanCapacityDto;
  max_effort: string;
}

export interface SpacePlanResponse {
  plan: SpacePlanDto | null;
  offers: PlanOfferDto[];
  usage: { seats: { used: number; allowed: number } } | null;
  settings_evaluation?: unknown;
  gating: "shadow" | "enforced" | "none";
}

export interface PlanPreviewResponse { ok: boolean; violations: PlanViolationDto[]; upgradeTo: string | null; upgrade_quote?: PlanQuoteDto | null }

const base = (spaceId: string) => `/v1/spaces/${encodeURIComponent(spaceId)}`;

export function getSpacePlan(spaceId: string, session: SessionCredentials): Promise<SpacePlanResponse> {
  return apiFetch<SpacePlanResponse>(`${base(spaceId)}/plan`, { session, cache: "no-store" });
}

/** POST plan/quote → {from,to,quote}; returns the quote. */
export async function quotePlanChangeRequest(spaceId: string, session: SessionCredentials, to: string): Promise<PlanQuoteDto> {
  const res = await apiFetch<{ quote: PlanQuoteDto }>(`${base(spaceId)}/plan/quote`, { method: "POST", body: JSON.stringify({ to }), session });
  return res.quote;
}

export type PlanChangeResult =
  | { status: "changed"; applied: boolean; scheduled: boolean }
  | { status: "checkout_required"; quote?: PlanQuoteDto }
  | { status: "downgrade_blocked"; violations: PlanViolationDto[] };

/** POST plan/change. 409 plan_change_requires_checkout is a normal outcome (self-serve is off by default). */
export async function changePlan(spaceId: string, session: SessionCredentials, to: string): Promise<PlanChangeResult> {
  try {
    const res = await apiFetch<{ applied?: boolean; scheduled?: boolean }>(`${base(spaceId)}/plan/change`, { method: "POST", body: JSON.stringify({ to }), session });
    return { status: "changed", applied: !!res.applied, scheduled: !!res.scheduled };
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      const body = (e.body ?? {}) as { quote?: PlanQuoteDto; violations?: PlanViolationDto[] };
      if (e.errorCode === "plan_change_requires_checkout") return { status: "checkout_required", ...(body.quote ? { quote: body.quote } : {}) };
      if (e.errorCode === "plan_downgrade_blocked") return { status: "downgrade_blocked", violations: body.violations ?? [] };
    }
    throw e;
  }
}

/** PATCH product-config?preview=1: validates the effort against the plan without saving. */
export function previewEffort(spaceId: string, session: SessionCredentials, effort: string): Promise<PlanPreviewResponse> {
  return apiFetch<PlanPreviewResponse>(`${base(spaceId)}/product-config?preview=1`, {
    method: "PATCH",
    body: JSON.stringify({ productConfig: { modelConfig: { effort } } }),
    session,
  });
}
