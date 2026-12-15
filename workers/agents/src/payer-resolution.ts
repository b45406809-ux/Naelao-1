/** D10.M5.1: deterministic payer choice. Message metadata is deliberately not an input. */
export type PayerKind = "space_wallet" | "group_pool" | "consumer_credits";
export type PayerResolution = { payer_kind: PayerKind; payer_id: string; model: string; reason: string };

export interface PayerResolutionContext {
  kind: "owner_chat" | "scheduled" | "automation" | "group" | "customer" | "bot_to_bot";
  model: string;
  botOwnerId?: string;
  callerId?: string;
  chainOriginatorId?: string;
  estimatedCredits?: number;
  groupPool?: {
    groupId: string;
    payerId: string;
    active: boolean;
    remainingCredits: number;
    callerRemainingCredits: number;
  };
  customerPlan?: { active: boolean; customerId: string };
}

const hasIdentity = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 128;
const validCredits = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

/** Resolve once from host-authenticated context. Callers persist the returned payer on the run. */
export function resolvePayer(ctx: PayerResolutionContext): PayerResolution {
  if (!hasIdentity(ctx.model)) throw new Error("payer_model_required");
  const owner = () => {
    if (!hasIdentity(ctx.botOwnerId)) throw new Error("payer_bot_owner_required");
    return { payer_kind: "space_wallet" as const, payer_id: ctx.botOwnerId, model: ctx.model, reason: "bot_owner_funds_run" };
  };
  const caller = () => {
    if (!hasIdentity(ctx.callerId)) throw new Error("payer_caller_required");
    return { payer_kind: "space_wallet" as const, payer_id: ctx.callerId, model: ctx.model, reason: "caller_funds_run" };
  };
  switch (ctx.kind) {
    case "owner_chat": return owner();
    case "scheduled":
    case "automation": return { ...owner(), reason: "bot_owner_funds_automation" };
    case "bot_to_bot":
      if (!hasIdentity(ctx.chainOriginatorId)) throw new Error("payer_chain_originator_required");
      return { payer_kind: "space_wallet", payer_id: ctx.chainOriginatorId, model: ctx.model, reason: "chain_originator_funds_hops" };
    case "group": {
      const estimate = ctx.estimatedCredits;
      const pool = ctx.groupPool;
      if (pool && hasIdentity(pool.groupId) && hasIdentity(pool.payerId) && pool.active
        && validCredits(estimate) && validCredits(pool.remainingCredits) && validCredits(pool.callerRemainingCredits)
        && pool.remainingCredits >= estimate && pool.callerRemainingCredits >= estimate) {
        return { payer_kind: "group_pool", payer_id: pool.payerId, model: ctx.model, reason: "host_pool_funds_group_run" };
      }
      return caller();
    }
    case "customer":
      if (ctx.customerPlan?.active && hasIdentity(ctx.customerPlan.customerId)) {
        return { payer_kind: "consumer_credits", payer_id: ctx.customerPlan.customerId, model: ctx.model, reason: "customer_plan_funds_run" };
      }
      return owner();
  }
}
