"use client";

import * as React from "react";
import { redeemSpaceMemberInvitation } from "@/lib/api";
import { useProductAuth, useSessionCredentials } from "@/lib/auth-provider";
import { useProduct } from "@/lib/product-context";
import { parseSpaceInvitationFragment } from "@/lib/space-invitation-link";
import { AuthButtonLink, AuthPage, productHref } from "@/ui/auth/AuthPage";
import { Button, Note, Ring } from "@/ui/kit";
import { t } from "@/lib/i18n/screens/shell";

const joined = (role: string) => role === "viewer" || role === "member" || role === "admin" ? t(`shell.page.invite.${role}`) : t("shell.page.invite.joinedAs", { role });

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
    <AuthPage title={t("shell.page.invite.in")} lead={<span role="status">{joined(accepted.role)}</span>}>
      {accepted.proposed && <Note>{t("shell.page.invite.jobPending", { job: accepted.proposed.replace(/[_-]+/g, " ") })}</Note>}
      <p className="n-grey">{t("shell.page.invite.nothingElse")}</p>
      <AuthButtonLink href={productHref(product.slug)}>{t("shell.phone.open")}</AuthButtonLink>
    </AuthPage>);
  if (broken) return <AuthPage title={t("shell.page.invite.broken")} lead={t("shell.page.invite.brokenBody")}><AuthButtonLink href={productHref(product.slug)}>{t("shell.phone.open")}</AuthButtonLink></AuthPage>;
  return (
    <AuthPage title={t("shell.page.invite.join")} lead={isHydrated && !isAuthenticated ? t("shell.page.invite.signInFirst") : t("shell.page.invite.whatYouSee")}>
      {!isHydrated ? <p role="status" className="n-line"><Ring state="running" />{t("shell.page.invite.checking")}</p>
        : !isAuthenticated ? <><AuthButtonLink href={productHref(product.slug, "login")} newTab>{t("shell.page.signIn")}</AuthButtonLink><Button tone="line" size="big" onClick={() => window.location.reload()}>{t("shell.page.invite.signedIn")}</Button></>
          : <Button tone="dark" size="big" busy={busy} disabled={!invite} onClick={() => void accept()}>{t("shell.page.invite.accept")}</Button>}
      {refused && <Note tone="bad">{t("shell.page.invite.refused")}</Note>}
    </AuthPage>);
}
