"use client";

// Shown while there is no Space to work in: the first one is still to be made, or setting it up is not done.
// The Space bot lives in a Space, so nothing of the usual frame can work here.

import { t } from "@/lib/i18n/translator";
import { t as st } from "@/lib/i18n/screens/shell";
import * as React from "react";
import { useProductAuth } from "@/lib/auth-provider";
import { LogoTile } from "../avatar";
import { Button, Loading, Note, plainError, useFeedback } from "../kit";
import { panelComponent } from "../panels/registry";
import { StarterPicker } from "../panels/work/setup";
import { parseRoute } from "../sessions";
import { useShell } from "./ShellData";

export function NoSpace() {
  const { spaceId, spaces, session, route } = useShell();
  const [starter, setStarter] = React.useState("");
  const { signOut } = useProductAuth();
  const { say } = useFeedback();
  const view = parseRoute(route), Spaces = panelComponent("spaces");
  React.useEffect(() => { document.title = st("shell.spaces"); }, []);
  return (
    <main className="n-page" id="main">
      <div className="n-page-card" style={{ width: "min(600px, 100%)" }}>
        <span className="n-line"><span className="n-brand"><LogoTile size={32} />naelao</span><Button size="small" icon="signOut" onClick={() => signOut().then(() => window.location.assign("/")).catch((cause) => say(plainError(cause)))}>{st("shell.signOut")}</Button></span>
        <ConfirmEmail />
        {!spaces.length && <>
          <p className="n-grey">{st("shell.noSpace.start")}</p>
          {/* The form below reads the template from the address when it starts. */}
          <StarterPicker picked={starter} onPick={({ id }) => { window.history.replaceState(null, "", `?template=${id}${window.location.hash}`); setStarter(id); }} />
        </>}
        <React.Suspense fallback={<Loading />}><div key={starter}><Spaces spaceId={spaceId} session={session} small={false} rest={view.kind === "hash" && view.name === "spaces" ? view.rest : []} /></div></React.Suspense>
      </div>
    </main>);
}

export function ConfirmEmail({ className }: { className?: string }) {
  const { me, go } = useShell();
  if (!me || me.email_verified) return null;
  return <div className={className}><Note tone="warn"><span className="n-line">{t("email.confirmNudge")}<Button size="small" tone="line" className="n-push" onClick={() => go("verify-email")}>{t("email.confirm")}</Button></span></Note></div>;
}
