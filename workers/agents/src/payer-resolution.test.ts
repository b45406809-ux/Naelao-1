import { describe, expect, it } from "vitest";
import { resolvePayer, type PayerResolutionContext } from "./payer-resolution.js";

const MODEL = "openrouter/z-ai/glm-5.3-flash";
const base = (kind: PayerResolutionContext["kind"], extra: Partial<PayerResolutionContext> = {}): PayerResolutionContext => ({
  kind, model: MODEL, botOwnerId: "owner-a", callerId: "caller-b", chainOriginatorId: "originator-c", estimatedCredits: 10, ...extra,
});
const pool = (overrides: Partial<NonNullable<PayerResolutionContext["groupPool"]>> = {}) => ({
  groupId: "group-1", payerId: "host-a", active: true, remainingCredits: 10, callerRemainingCredits: 10, ...overrides,
});
const result = (payer_kind: "space_wallet" | "group_pool" | "consumer_credits", payer_id: string, reason: string) => ({ payer_kind, payer_id, model: MODEL, reason });

const cases: Array<[string, PayerResolutionContext, ReturnType<typeof result>]> = [
  ["owner chat uses bot owner", base("owner_chat"), result("space_wallet", "owner-a", "bot_owner_funds_run")],
  ["owner chat does not need caller identity", base("owner_chat", { callerId: undefined }), result("space_wallet", "owner-a", "bot_owner_funds_run")],
  ["owner chat honors the host selected model", base("owner_chat", { model: "openrouter/vendor/model" }), { ...result("space_wallet", "owner-a", "bot_owner_funds_run"), model: "openrouter/vendor/model" }],
  ["owner chat does not switch payer for a caller", base("owner_chat", { callerId: "another-caller" }), result("space_wallet", "owner-a", "bot_owner_funds_run")],
  ["scheduled run uses bot owner", base("scheduled"), result("space_wallet", "owner-a", "bot_owner_funds_automation")],
  ["scheduled run ignores caller identity", base("scheduled", { callerId: "operator-b" }), result("space_wallet", "owner-a", "bot_owner_funds_automation")],
  ["automation uses bot owner", base("automation"), result("space_wallet", "owner-a", "bot_owner_funds_automation")],
  ["automation uses owner when caller is absent", base("automation", { callerId: undefined }), result("space_wallet", "owner-a", "bot_owner_funds_automation")],
  ["funded group pool admits exactly the estimate", base("group", { groupPool: pool() }), result("group_pool", "host-a", "host_pool_funds_group_run")],
  ["group falls back when pool is inactive", base("group", { groupPool: pool({ active: false }) }), result("space_wallet", "caller-b", "caller_funds_run")],
  ["group falls back when total pool balance is short", base("group", { groupPool: pool({ remainingCredits: 9 }) }), result("space_wallet", "caller-b", "caller_funds_run")],
  ["group falls back when caller cap is short", base("group", { groupPool: pool({ callerRemainingCredits: 9 }) }), result("space_wallet", "caller-b", "caller_funds_run")],
  ["group without pool uses caller", base("group"), result("space_wallet", "caller-b", "caller_funds_run")],
  ["group without a usable estimate uses caller", base("group", { estimatedCredits: undefined, groupPool: pool() }), result("space_wallet", "caller-b", "caller_funds_run")],
  ["customer plan uses consumer credits", base("customer", { customerPlan: { active: true, customerId: "customer-1" } }), result("consumer_credits", "customer-1", "customer_plan_funds_run")],
  ["inactive customer plan bills bot owner", base("customer", { customerPlan: { active: false, customerId: "customer-1" } }), result("space_wallet", "owner-a", "bot_owner_funds_run")],
  ["customer without sold plan bills bot owner", base("customer"), result("space_wallet", "owner-a", "bot_owner_funds_run")],
  ["customer plan identity is per customer", base("customer", { customerPlan: { active: true, customerId: "customer-2" } }), result("consumer_credits", "customer-2", "customer_plan_funds_run")],
  ["customer default does not use caller identity", base("customer", { callerId: "different-customer" }), result("space_wallet", "owner-a", "bot_owner_funds_run")],
  ["customer with empty plan identity falls back to owner", base("customer", { customerPlan: { active: true, customerId: "" } }), result("space_wallet", "owner-a", "bot_owner_funds_run")],
  ["bot chain charges originator", base("bot_to_bot"), result("space_wallet", "originator-c", "chain_originator_funds_hops")],
  ["bot chain ignores current hop caller", base("bot_to_bot", { callerId: "hop-owner" }), result("space_wallet", "originator-c", "chain_originator_funds_hops")],
  ["bot chain payer follows a different originator", base("bot_to_bot", { chainOriginatorId: "originator-d" }), result("space_wallet", "originator-d", "chain_originator_funds_hops")],
  ["bot chain does not use group pool without group run kind", base("bot_to_bot", { groupPool: pool() }), result("space_wallet", "originator-c", "chain_originator_funds_hops")],
];

describe("D10.M5.1 payer resolver", () => {
  it.each(cases)("T0-30: %s", (_name, ctx, expected) => expect(resolvePayer(ctx)).toEqual(expected));

  it("T0-31: ignores a spoofed payer_id in untrusted message metadata", () => {
    const ctx = { ...base("group", { callerId: "caller-real" }), metadata: { payer_id: "attacker" } } as PayerResolutionContext;
    expect(resolvePayer(ctx)).toEqual(result("space_wallet", "caller-real", "caller_funds_run"));
  });

  it("D10.4 quota farming: callers sharing a bot remain charged to their own wallets", () => {
    const sharedBot = { botOwnerId: "host-a", groupPool: undefined };
    const callerA = resolvePayer(base("group", { ...sharedBot, callerId: "free-account-a" }));
    const callerB = resolvePayer(base("group", { ...sharedBot, callerId: "free-account-b" }));

    expect(callerA).toMatchObject({ payer_kind: "space_wallet", payer_id: "free-account-a", reason: "caller_funds_run" });
    expect(callerB).toMatchObject({ payer_kind: "space_wallet", payer_id: "free-account-b", reason: "caller_funds_run" });
    expect(callerA.payer_id).not.toBe(callerB.payer_id);
    expect([callerA.payer_id, callerB.payer_id]).not.toContain(sharedBot.botOwnerId);
  });

  it("fails closed when a required payer identity or model is absent", () => {
    expect(() => resolvePayer(base("owner_chat", { botOwnerId: undefined }))).toThrow("payer_bot_owner_required");
    expect(() => resolvePayer(base("group", { callerId: undefined }))).toThrow("payer_caller_required");
    expect(() => resolvePayer(base("bot_to_bot", { chainOriginatorId: undefined }))).toThrow("payer_chain_originator_required");
    expect(() => resolvePayer(base("owner_chat", { model: "" }))).toThrow("payer_model_required");
  });
});
