// Which roles the Settings › Members dropdown offers. Mirrors the Spaces Worker's
// decideMemberRoleChange (workers/spaces/src/member-role-change.ts); the server stays the authority.

import type { ChatRetentionDays } from "@/lib/api";

export type MemberRole = "member" | "admin" | "owner";

export const MEMBER_ROLE_LABEL: Record<MemberRole, string> = { owner: "Owner", admin: "Admin", member: "Member" };

const RANK: Record<string, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };

/** Roles the actor may pick for this member, current role included. One or zero entries means
 *  there is nothing to choose, so the UI shows a plain pill. */
export function assignableRoles(input: {
  actorRole: string | null | undefined;
  actorId: string | null | undefined;
  targetId: string;
  targetRole: string;
  activeOwnerCount: number;
}): MemberRole[] {
  const { actorRole, actorId, targetId, targetRole, activeOwnerCount } = input;
  if (actorRole !== "owner" && actorRole !== "admin") return [];
  if (targetRole === "owner" && actorRole !== "owner") return [];
  if (targetRole === "owner" && activeOwnerCount <= 1) return [];
  const all: MemberRole[] = actorRole === "owner" ? ["member", "admin", "owner"] : ["member", "admin"];
  const self = !!actorId && actorId === targetId;
  return all.filter((role) => role === targetRole || !self || RANK[role]! <= (RANK[targetRole] ?? 0));
}

const ROLE_ERRORS: Record<string, string> = {
  owner_required_for_owner_change: "Only an owner can make or change an owner.",
  self_promotion_forbidden: "You can't raise your own role.",
  last_owner_required: "A Space needs at least one owner. Make someone else an owner first.",
  owner_or_admin_required: "Only owners and admins can change roles.",
  member_not_found: "That person is no longer a member.",
  member_role_conflict: "Someone else changed this role. Reload and try again.",
};

export function memberRoleErrorText(errorCode: string | undefined): string {
  return (errorCode && ROLE_ERRORS[errorCode]) || "Couldn't change the role. Try again.";
}

export const CHAT_RETENTION_OPTIONS: Array<{ value: ChatRetentionDays; label: string }> = [
  { value: null, label: "Forever" },
  { value: 365, label: "1 year" },
  { value: 90, label: "90 days" },
  { value: 30, label: "30 days" },
];

export function chatRetentionLabel(value: ChatRetentionDays): string {
  return CHAT_RETENTION_OPTIONS.find((option) => option.value === value)?.label ?? "Forever";
}
