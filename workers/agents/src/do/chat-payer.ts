import { resolvePayer, type PayerResolution, type PayerResolutionContext } from "../payer-resolution.js";

/** D10.8.10: the send path's view of who is talking. Group-guest chats are W3 and are not classified here. */
export interface SendPathFacts {
  callerRole?: string | undefined;
  /** Set on a bot-to-bot hop; the payer is the originator of the chain. */
  chainOriginatorId?: string | undefined;
  /** Set for a guest group chat; guest handling belongs to W3 and returns null here. */
  isGroupGuest?: boolean;
}

export interface SendPathPayerInput extends SendPathFacts {
  model: string;
  /** Required for owner and customer chats (the bot owner funds them). */
  botOwnerId?: string | undefined;
  /** The authenticated caller; used only for group chats. */
  callerId?: string | undefined;
  customerPlan?: { active: boolean; customerId: string } | undefined;
}

/** Chat kind from host-authenticated send-path facts only. Message metadata is never an input. */
export function sendPathChatKind(facts: SendPathFacts): PayerResolutionContext["kind"] | null {
  if (facts.isGroupGuest) return null;
  if (facts.chainOriginatorId) return "bot_to_bot";
  if (facts.callerRole === "product_end_user") return "customer";
  return "owner_chat";
}

/** Resolve the payer for an owner, member or customer send. Returns null for guest group chats (W3). */
export function resolveSendPathPayer(input: SendPathPayerInput): PayerResolution | null {
  const kind = sendPathChatKind(input);
  if (!kind) return null;
  return resolvePayer({
    kind, model: input.model,
    ...(input.botOwnerId !== undefined ? { botOwnerId: input.botOwnerId } : {}),
    ...(input.callerId !== undefined ? { callerId: input.callerId } : {}),
    ...(input.chainOriginatorId !== undefined ? { chainOriginatorId: input.chainOriginatorId } : {}),
    ...(input.customerPlan !== undefined ? { customerPlan: input.customerPlan } : {}),
  });
}
