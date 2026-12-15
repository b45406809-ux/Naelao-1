"use client";

// A member's role: a dropdown for owners/admins who may change it, otherwise a plain pill.
// The change is applied optimistically through `onChange` and rolled back if the server refuses.

import * as React from "react";
import { ApiError, updateSpaceMemberRole, type SessionCredentials, type SpaceMember } from "@/lib/api";
import { assignableRoles, MEMBER_ROLE_LABEL, memberRoleErrorText, type MemberRole } from "@/lib/member-roles";

export function MemberRolePill({ member, spaceId, session, actorRole, actorId, activeOwnerCount, onChange, className = "lst-pill" }: {
  member: SpaceMember;
  spaceId: string;
  session: SessionCredentials | null;
  actorRole: string | null | undefined;
  actorId: string | null | undefined;
  activeOwnerCount: number;
  onChange: (endUserId: string, role: SpaceMember["role"]) => void;
  className?: string;
}) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const label = MEMBER_ROLE_LABEL[member.role as MemberRole] ?? member.role;
  const options = session ? assignableRoles({ actorRole, actorId, targetId: member.end_user_id, targetRole: member.role, activeOwnerCount }) : [];
  if (options.length <= 1) return <span className={className}>{label}</span>;

  async function change(next: MemberRole) {
    if (!session || next === member.role) return;
    const previous = member.role;
    setBusy(true);
    setError(null);
    onChange(member.end_user_id, next);
    try {
      await updateSpaceMemberRole(spaceId, member.end_user_id, next, session);
    } catch (caught) {
      onChange(member.end_user_id, previous);
      setError(memberRoleErrorText(caught instanceof ApiError ? caught.errorCode : undefined));
    } finally {
      setBusy(false);
    }
  }

  const name = member.display_name?.trim() || member.email?.trim() || "member";
  return (
    <span className="lst-role-control">
      <select
        className={`${className} lst-pill-select`}
        aria-label={`Role for ${name}`}
        value={member.role}
        disabled={busy}
        onChange={(event) => void change(event.target.value as MemberRole)}
      >
        {options.map((role) => <option key={role} value={role}>{MEMBER_ROLE_LABEL[role]}</option>)}
      </select>
      {error && <span className="lst-role-error" role="alert">{error}</span>}
    </span>
  );
}
