// D02.W3: which remove / suspend actions the Members page offers for one member. Mirrors
// decideMemberRemoval in workers/spaces/src/member-role-change.ts. The server re-checks every
// request, so a stale UI can only show a refusal, never grant an action.

export interface MemberActionInput {
  actorId: string | null | undefined;
  actorRole: string | null | undefined;
  targetId: string;
  targetRole: string;
  activeOwnerCount: number;
  targetSuspended: boolean;
}

export interface MemberActions {
  canRemove: boolean;
  canSuspend: boolean;
}

const NONE: MemberActions = { canRemove: false, canSuspend: false };

export function memberActionsFor(input: MemberActionInput): MemberActions {
  const { actorId, actorRole, targetId, targetRole, activeOwnerCount, targetSuspended } = input;
  if (actorRole !== "owner" && actorRole !== "admin") return NONE;
  if (!actorId || actorId === targetId) return NONE;
  if (targetRole === "owner" && actorRole !== "owner") return NONE;
  if (targetRole === "owner" && activeOwnerCount <= 1) return NONE;
  return { canRemove: true, canSuspend: !targetSuspended };
}
