"use client";

import * as React from "react";
import { redeemSpaceMemberInvitation } from "@/lib/api";
import { useProductAuth, useSessionCredentials } from "@/lib/auth-provider";
import { useProduct } from "@/lib/product-context";
import { parseSpaceInvitationFragment } from "@/lib/space-invitation-link";
import { AuthButtonLink, AuthPage, productHref } from "@/ui/auth/AuthPage";
import { Button, Note, Ring } from "@/ui/kit";

const MEANS: Record<string, string> = { viewer: "You can look, not change things.", member: "You see shared projects and can ask the bots for work.", admin: "You can also manage people and bots." };

export default function AcceptSpaceInvitationPage() {
  const product = useProduct();
  const { isHydrated, isAuthenticated } = useProductAuth();
  const session = useSessionCredentials();
  const [invite, setInvite] = React.useState<ReturnType<typeof parseSpaceInvitationFragment>>(null);
  const [accepted, setAccepted] = React.useState<{ role: string; proposed: string | null } | null>(null);
  const [broken, setBroken] = React.useState(false);
  const [refused, setRefused] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!isHydrated) return;
    const payload = parseSpaceInvitationFragment(window.location.hash);
    if (payload) setInvite(payload); else setBroken((now) => now || !invite);
    // The one-time token never reaches the server through the address. Signed in, it is kept here only and leaves
    // history; signed out it stays in the address, so signing in on another tab and reloading goes on from here.
    if (isAuthenticated || !payload) window.history.replaceState(null, "", window.location.pathname + window.location.search);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `invite` is this effect's own result.
  }, [isHydrated, isAuthenticated]);

  async function accept() {
    if (!invite || !session || busy) return;
    setBusy(true);
    setRefused(false);
    try {
      const result = await redeemSpaceMemberInvitation(invite.spaceId, session, invite.invitationId, invite.token);
      setAccepted({ role: result.role, proposed: result.business_role_id });
    } catch { setRefused(true); } finally { setBusy(false); }
  }

  if (accepted) return (
    <AuthPage title="You're in" lead={<span role="status">You joined as {accepted.role}. {MEANS[accepted.role]}</span>}>
      {accepted.proposed && <Note>Your job, {accepted.proposed.replace(/[_-]+/g, " ")}, is waiting for the owner to approve. It gives no extra access until then.</Note>}
      <p className="n-grey">The invite opens nothing else to you. Bots, apps and files are shared with you one by one.</p>
      <AuthButtonLink href={productHref(product.slug)}>Open Naelao</AuthButtonLink>
    </AuthPage>);
  if (broken) return <AuthPage title="This invite doesn't work" lead="The link is incomplete or no longer valid. Ask the person who sent it for a new one."><AuthButtonLink href={productHref(product.slug)}>Open Naelao</AuthButtonLink></AuthPage>;
  return (
    <AuthPage title="Join your team's Space" lead={isHydrated && !isAuthenticated ? "Sign in first, with the email the invite was sent to. Then come back to this page." : "You see what is shared there. Your own bots and chats stay yours."}>
      {!isHydrated ? <p role="status" className="n-line"><Ring state="running" />Checking who you are</p>
        : !isAuthenticated ? <><AuthButtonLink href={productHref(product.slug, "login")} newTab>Sign in</AuthButtonLink><Button tone="line" size="big" onClick={() => window.location.reload()}>I signed in</Button></>
          : <Button tone="dark" size="big" busy={busy} disabled={!invite} onClick={() => void accept()}>Accept Space invitation</Button>}
      {refused && <Note tone="bad">The invite could not be accepted. It may have expired or been cancelled, or it was sent to another email than the one you are signed in with. Confirm that email first, or ask for a new invite.</Note>}
    </AuthPage>);
}
