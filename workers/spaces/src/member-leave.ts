// D02.W2 Space leave: POST /spaces/:spaceId/leave. A member may leave unless they are the last
// active owner or still own active bots in this Space. Owned bots must be transferred or archived
// first; the refusal lists them so the caller knows what to resolve (spec D02.M2.7).

export type LeaveDecision =
  | { ok: true }
  | { ok: false; status: 404 | 409; error_code: string; bots?: Array<{ id: string; name: string }> };

export function decideSpaceLeave(input: {
  actorRole: string | null;
  activeOwnerCount: number;
  ownedBots: Array<{ id: string; name: string }>;
}): LeaveDecision {
  const { actorRole, activeOwnerCount, ownedBots } = input;
  if (!actorRole) return { ok: false, status: 404, error_code: "member_not_found" };
  if (actorRole === "owner" && activeOwnerCount <= 1) return { ok: false, status: 409, error_code: "last_owner_required" };
  if (ownedBots.length > 0) return { ok: false, status: 409, error_code: "owned_bots_block_leave", bots: ownedBots };
  return { ok: true };
}
