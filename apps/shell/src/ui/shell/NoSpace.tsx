"use client";

// Shown while there is no Space to work in: the first one is still to be made, or setting it up is not done.
// The Space bot lives in a Space, so nothing of the usual frame can work here.

import * as React from "react";
import { useProductAuth } from "@/lib/auth-provider";
import { LogoTile } from "../avatar";
import { Button, Loading, Note, plainError, useFeedback } from "../kit";
import { panelComponent } from "../panels/registry";
import { parseRoute } from "../sessions";
import { useShell } from "./ShellData";

export function NoSpace() {
  const { spaceId, session, route } = useShell();
  const { signOut } = useProductAuth();
  const { say } = useFeedback();
  const view = parseRoute(route), Spaces = panelComponent("spaces");
  React.useEffect(() => { document.title = "Spaces"; }, []);
  return (
    <main className="n-page" id="main">
      <div className="n-page-card" style={{ width: "min(600px, 100%)" }}>
        <span className="n-line"><span className="n-brand"><LogoTile size={32} />naelao</span><Button size="small" icon="signOut" onClick={() => signOut().then(() => window.location.assign("/")).catch((cause) => say(plainError(cause)))}>Sign out</Button></span>
        <ConfirmEmail />
        <React.Suspense fallback={<Loading />}><div><Spaces spaceId={spaceId} session={session} small={false} rest={view.kind === "hash" && view.name === "spaces" ? view.rest : []} /></div></React.Suspense>
      </div>
    </main>);
}

export function ConfirmEmail({ className }: { className?: string }) {
  const { me, go } = useShell();
  if (!me || me.email_verified) return null;
  return <div className={className}><Note tone="warn"><span className="n-line">Confirm your email so you never lose this account.<Button size="small" tone="line" className="n-push" onClick={() => go("verify-email")}>Confirm</Button></span></Note></div>;
}
