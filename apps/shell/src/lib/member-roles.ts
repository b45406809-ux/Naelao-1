// Which roles the Settings › Members dropdown offers. Mirrors the Spaces Worker's
// decideMemberRoleChange (workers/spaces/src/member-role-change.ts); the server stays the authority.

import { t as st } from "@/lib/i18n/screens/words";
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

const ROLE_ERRORS = {
  owner_required_for_owner_change: "words.role.ownerOnly",
  self_promotion_forbidden: "words.role.selfPromotion",
  last_owner_required: "words.role.lastOwner",
  owner_or_admin_required: "words.role.adminsOnly",
  member_not_found: "words.role.notMember",
  member_role_conflict: "words.role.conflict",
} as const;

export function memberRoleErrorText(errorCode: string | undefined): string {
  const key = errorCode ? ROLE_ERRORS[errorCode as keyof typeof ROLE_ERRORS] : undefined;
  return st(key ?? "words.role.failed");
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
