"use client";

import * as React from "react";
import { completeGoogleSignIn } from "@/lib/productAccount";
import { AuthLink, AuthPage, failure } from "@/ui/auth/AuthPage";
import { Note, Ring } from "@/ui/kit";
import { t } from "@/lib/i18n/screens/shell";

/** The one return address Google knows; which product to go back to is remembered in this tab. */
export default function GoogleCallbackPage() {
  const [error, setError] = React.useState<string | null>(null);
  const started = React.useRef(false);

  React.useEffect(() => {
    if (started.current) return;
    started.current = true;
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code"), state = params.get("state");
    // The one-time code must not stay in the address bar or history.
    window.history.replaceState(window.history.state, "", window.location.pathname);
    if (!code || !state) { setError(t("shell.page.google.cancelled")); return; }
    completeGoogleSignIn(code, state)
      // A full load, so the app reads the new session from storage.
      .then((slug) => window.location.replace(`/p/${encodeURIComponent(slug)}`))
      .catch((cause) => setError(failure(cause, t("shell.page.google.failed"))));
  }, []);

  return (
    <AuthPage title={error ? t("shell.page.google.notSignedIn") : t("shell.page.google.signingIn")} foot={<AuthLink href="/">{t("shell.page.google.backToStart")}</AuthLink>}>
      {error ? <Note tone="bad">{error}</Note> : <p role="status" className="n-line"><Ring state="running" />{t("shell.page.google.finishing")}</p>}
    </AuthPage>);
}
