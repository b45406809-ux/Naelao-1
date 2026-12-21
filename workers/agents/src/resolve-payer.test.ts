import { describe, expect, it } from "vitest";
import { resolveChatPayer, type ChatPayerInput } from "./resolve-payer.js";

// D10.8.10 / D10.M5.2 / D04.M4.1: chat-context payer, guest model choice and price/balance reply.
const OWNER_MODEL = "openrouter/z-ai/glm-5.3-flash";
const GUEST_MODEL = "openrouter/vendor/guest-model";
const FALLBACK_MODEL = "openrouter/vendor/cheap-fallback";
const prices: Record<string, number | undefined> = {
  [OWNER_MODEL]: 2,
  [GUEST_MODEL]: 10,
  [FALLBACK_MODEL]: 3,
  "openrouter/vendor/unpriced": undefined,
};
const estimateCredits = (model: string) => prices[model];

const base = (extra: Partial<ChatPayerInput> = {}): ChatPayerInput => ({
  chat: "guest",
  requestedModel: OWNER_MODEL,
  botOwnerId: "owner-a",
  callerId: "guest-b",
  guestModel: GUEST_MODEL,
  guestFallbackModel: FALLBACK_MODEL,
  estimateCredits,
  callerHeadroomCredits: 50,
  ...extra,
});

describe("D10.8.10 chat payer resolution", () => {
  it("owner chat runs on the requested model and bills the bot owner", () => {
    const decision = resolveChatPayer(base({ chat: "owner", callerId: "owner-a", guestModel: undefined, callerHeadroomCredits: 0 }));
    expect(decision).toEqual({
      outcome: "run",
      model: OWNER_MODEL,
      fallback_used: false,
      payer: { payer_kind: "space_wallet", payer_id: "owner-a", model: OWNER_MODEL, reason: "bot_owner_funds_run" },
    });
  });

  it("guest whose balance covers the guest model runs it on the caller's wallet", () => {
    const decision = resolveChatPayer(base({ callerHeadroomCredits: 10 }));
    expect(decision).toEqual({
      outcome: "run",
      model: GUEST_MODEL,
      fallback_used: false,
      payer: { payer_kind: "space_wallet", payer_id: "guest-b", model: GUEST_MODEL, reason: "caller_funds_run" },
    });
  });

  it("guest without an owner guest model uses the requested model", () => {
    const decision = resolveChatPayer(base({ guestModel: undefined, callerHeadroomCredits: 2 }));
    expect(decision).toMatchObject({ outcome: "run", model: OWNER_MODEL, fallback_used: false });
  });

  it("guest short of the guest model runs the affordable fallback and says so", () => {
    const decision = resolveChatPayer(base({ callerHeadroomCredits: 5 }));
    expect(decision).toMatchObject({
      outcome: "run",
      model: FALLBACK_MODEL,
      fallback_used: true,
      notice: "Ran on the host's fallback model because your balance cannot cover the guest model.",
      payer: { payer_kind: "space_wallet", payer_id: "guest-b", model: FALLBACK_MODEL, reason: "caller_funds_run" },
    });
  });

  it("guest short of both models gets the price and balance reply and no model call", () => {
    const decision = resolveChatPayer(base({ callerHeadroomCredits: 2 }));
    expect(decision).toEqual({
      outcome: "price_balance_reply",
      estimate_credits: 10,
      balance_credits: 2,
      message: "Running this costs about 10 credits; your balance is 2. Top up or ask the host to sponsor.",
    });
  });

  it("guest without a fallback gets the price and balance reply", () => {
    const decision = resolveChatPayer(base({ guestFallbackModel: undefined, callerHeadroomCredits: 9 }));
    expect(decision).toMatchObject({ outcome: "price_balance_reply", estimate_credits: 10, balance_credits: 9 });
  });

  it("guest with headroom exactly equal to the estimate runs the guest model", () => {
    expect(resolveChatPayer(base({ callerHeadroomCredits: 10 }))).toMatchObject({ outcome: "run", model: GUEST_MODEL });
  });

  it("an unpriced guest model is refused before any model call", () => {
    const decision = resolveChatPayer(base({ guestModel: "openrouter/vendor/unpriced", callerHeadroomCredits: 500 }));
    expect(decision.outcome).toBe("unpriced_refused");
  });

  it("an unaffordable fallback is never run even when it is unpriced", () => {
    const decision = resolveChatPayer(base({ guestFallbackModel: "openrouter/vendor/unpriced", callerHeadroomCredits: 5 }));
    expect(decision).toMatchObject({ outcome: "price_balance_reply" });
  });

  it("a funded host pool covers the guest call even when the caller has no balance", () => {
    const decision = resolveChatPayer(base({
      callerHeadroomCredits: 0,
      groupPool: { groupId: "group-1", payerId: "host-a", active: true, remainingCredits: 100, callerRemainingCredits: 10 },
    }));
    expect(decision).toEqual({
      outcome: "run",
      model: GUEST_MODEL,
      fallback_used: false,
      payer: { payer_kind: "group_pool", payer_id: "host-a", model: GUEST_MODEL, reason: "host_pool_funds_group_run" },
    });
  });

  it("an exhausted host pool falls back to the caller's own balance", () => {
    const decision = resolveChatPayer(base({
      callerHeadroomCredits: 10,
      groupPool: { groupId: "group-1", payerId: "host-a", active: true, remainingCredits: 9, callerRemainingCredits: 10 },
    }));
    expect(decision).toMatchObject({ outcome: "run", payer: { payer_kind: "space_wallet", payer_id: "guest-b" } });
  });

  it("fails closed when the owner chat has no verified bot owner", () => {
    expect(() => resolveChatPayer(base({ chat: "owner", botOwnerId: undefined }))).toThrow("payer_bot_owner_required");
  });

  it("fails closed when a guest call has no caller identity", () => {
    expect(() => resolveChatPayer(base({ callerId: "" }))).toThrow("payer_caller_required");
  });
});
