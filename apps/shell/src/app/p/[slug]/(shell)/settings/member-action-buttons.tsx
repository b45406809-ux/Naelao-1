// D02.W3: suspend or remove one member on the Members page. The server re-checks every request; the
// buttons only show what the member actions rule allows (lib/member-actions.ts).

import * as React from "react";
import { ApiError, removeSpaceMember, suspendSpaceMember, type SessionCredentials, type SpaceMember } from "@/lib/api";
import { memberActionsFor } from "@/lib/member-actions";
import { memberRoleErrorText } from "@/lib/member-roles";

/** D02.W3: suspend or remove one member. Removal asks for a second click. The server re-checks
 *  every request; the buttons only show what the member actions rule allows. */
export function MemberActionButtons({ member, name, spaceId, session, actorRole, actorId, activeOwnerCount, onRemoved, onSuspended }: {
  member: SpaceMember;
  name: string;
  spaceId: string;
  session: SessionCredentials | null;
  actorRole: string | null | undefined;
  actorId: string | null | undefined;
  activeOwnerCount: number;
  onRemoved: (endUserId: string) => void;
  onSuspended: (endUserId: string) => void;
}) {
  const [pending, setPending] = React.useState<"remove" | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const actions = memberActionsFor({
    actorId, actorRole, targetId: member.end_user_id, targetRole: member.role, activeOwnerCount,
    targetSuspended: member.status === "suspended",
  });
  if (!session || (!actions.canRemove && !actions.canSuspend)) return null;

  async function run(action: "remove" | "suspend") {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      if (action === "remove") {
        await removeSpaceMember(spaceId, member.end_user_id, session);
        onRemoved(member.end_user_id);
      } else {
        await suspendSpaceMember(spaceId, member.end_user_id, session);
        onSuspended(member.end_user_id);
      }
      setPending(null);
    } catch (caught) {
      setError(caught instanceof ApiError && caught.errorCode ? memberRoleErrorText(caught.errorCode) : "Couldn't update this member. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="lpa-member-actions">
      {actions.canSuspend && (
        <button type="button" className="lpa-btn lpa-btn-sm" disabled={busy} aria-label={`Suspend ${name}`} onClick={() => void run("suspend")}>Suspend</button>
      )}
      {actions.canRemove && pending !== "remove" && (
        <button type="button" className="lpa-btn lpa-btn-sm" disabled={busy} aria-label={`Remove ${name}`} onClick={() => setPending("remove")}>Remove</button>
      )}
      {actions.canRemove && pending === "remove" && (
        <>
          <button type="button" className="lpa-btn lpa-btn-sm" disabled={busy} aria-label={`Confirm removing ${name}`} onClick={() => void run("remove")}>Confirm remove</button>
          <button type="button" className="lpa-btn lpa-btn-sm" disabled={busy} onClick={() => setPending(null)}>Cancel</button>
        </>
      )}
      {error && <span className="lst-role-error" role="alert">{error}</span>}
    </span>
  );
}
