import { describe, expect, it } from "vitest";
import { resolveSendPathPayer, sendPathChatKind } from "./chat-payer.js";

// D10.8.10 T0: the payer chosen per send-path chat kind. Owner and member chats fund from the bot
// owner, customers from their own sold plan (or the bot owner), chain hops from the originator.
const MODEL = "openrouter/z-ai/glm-5.3-flash";

describe("D10.8.10 send-path payer per chat kind", () => {
  it("classifies owner, member and customer sends and leaves guest group chats to W3", () => {
    expect(sendPathChatKind({ callerRole: "DEV_OPERATOR" })).toBe("owner_chat");
    expect(sendPathChatKind({ callerRole: "product_end_user" })).toBe("customer");
    expect(sendPathChatKind({ callerRole: "product_end_user", chainOriginatorId: "origin-1" })).toBe("bot_to_bot");
    expect(sendPathChatKind({ callerRole: "product_end_user", isGroupGuest: true })).toBeNull();
  });

  it("owner and member sends are funded by the bot owner, whoever the caller is", () => {
    for (const callerRole of ["DEV_OPERATOR", "member"]) {
      expect(resolveSendPathPayer({ callerRole, model: MODEL, botOwnerId: "owner-a", callerId: "member-b" }))
        .toEqual({ payer_kind: "space_wallet", payer_id: "owner-a", model: MODEL, reason: "bot_owner_funds_run" });
    }
  });

  it("owner chat without a resolved bot owner refuses instead of charging a guessed payer", () => {
    expect(() => resolveSendPathPayer({ callerRole: "DEV_OPERATOR", model: MODEL, callerId: "member-b" })).toThrow("payer_bot_owner_required");
  });

  it("customer chats use the customer's sold plan when active, otherwise the bot owner", () => {
    expect(resolveSendPathPayer({ callerRole: "product_end_user", model: MODEL, botOwnerId: "owner-a",
      customerPlan: { active: true, customerId: "customer-1" } }))
      .toEqual({ payer_kind: "consumer_credits", payer_id: "customer-1", model: MODEL, reason: "customer_plan_funds_run" });
    expect(resolveSendPathPayer({ callerRole: "product_end_user", model: MODEL, botOwnerId: "owner-a",
      customerPlan: { active: false, customerId: "customer-1" } }))
      .toEqual({ payer_kind: "space_wallet", payer_id: "owner-a", model: MODEL, reason: "bot_owner_funds_run" });
  });

  it("bot-to-bot hops are funded by the chain originator, not the hop caller", () => {
    expect(resolveSendPathPayer({ callerRole: "product_end_user", chainOriginatorId: "origin-1", model: MODEL, botOwnerId: "owner-a", callerId: "hop-owner" }))
      .toEqual({ payer_kind: "space_wallet", payer_id: "origin-1", model: MODEL, reason: "chain_originator_funds_hops" });
  });

  it("guest group chats return null here, so the W3 path owns their payer", () => {
    expect(resolveSendPathPayer({ callerRole: "product_end_user", isGroupGuest: true, model: MODEL, botOwnerId: "owner-a" })).toBeNull();
  });
});
