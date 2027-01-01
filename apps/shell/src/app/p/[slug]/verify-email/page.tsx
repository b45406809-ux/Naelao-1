"use client";

// Confirms an email address. Open without signing in: the link may be opened on another device than the
// one the account was made on.

import * as React from "react";
import { useRouter } from "next/navigation";
import { getMe } from "@/lib/api";
import { useProductAuth, useSessionCredentials } from "@/lib/auth-provider";
import { resendVerification, verifyEmail } from "@/lib/productAccount";
import { useProduct } from "@/lib/product-context";
import { AuthButtonLink, AuthLink, AuthPage, failure, productHref } from "@/ui/auth/AuthPage";
import { Button, Field, Input, More, Note, Ring } from "@/ui/kit";
import { t } from "@/lib/i18n/screens/shell";

export default function VerifyEmailPage() {
  const product = useProduct();
  const router = useRouter();
  const { isHydrated, isAuthenticated } = useProductAuth();
  const session = useSessionCredentials();
  const [status, setStatus] = React.useState<"idle" | "checking" | "done">("idle");
  const [error, setError] = React.useState<string | null>(null);
  const [linkToken, setLinkToken] = React.useState<string | null | undefined>(undefined);
  const [typedToken, setTypedToken] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [knownEmail, setKnownEmail] = React.useState<string | null>(null);
  const [sent, setSent] = React.useState(false);
  const signedIn = isHydrated && isAuthenticated;

  const verify = React.useCallback(async (token: string) => {
    setStatus("checking");
    setError(null);
    try { await verifyEmail(product.space_id, token); setStatus("done"); }
    catch (cause) { setStatus("idle"); setError(failure(cause, t("shell.page.linkInvalid"))); }
  }, [product.space_id]);

  React.useEffect(() => {
    const read = () => {
      const url = new URL(window.location.href);
      const token = url.searchParams.get("token") ?? new URLSearchParams(url.hash.slice(1)).get("token");
      setLinkToken((now) => token ?? now ?? null);
      if (!token) return;
      // The token leaves the address bar and history before it is used.
      url.searchParams.delete("token");
      url.hash = "";
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}`);
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  React.useEffect(() => { if (linkToken) void verify(linkToken); }, [linkToken, verify]);

  React.useEffect(() => {
    if (session) getMe(product.space_id, session).then((me) => { if (me.email) setKnownEmail(me.email); }).catch(() => {});
  }, [session, product.space_id]);

  // The answer never says whether an email went out, so neither does this page. Being told to slow down is about
  // the caller, not the account, so that one is said.
  const resend = React.useCallback(async (address: string) => {
    setSent(false);
    setError(null);
    try { await resendVerification(product.space_id, address); }
    catch (cause) { if ((cause as { status?: number }).status === 429) return setError(t("shell.page.verify.tooMany")); }
    setSent(true);
  }, [product.space_id]);
  // Coming here signed in and without a link is asking for one. Once only: React may run an effect twice.
  const asked = React.useRef(false);
  React.useEffect(() => {
    if (linkToken !== null || !knownEmail || asked.current) return;
    asked.current = true;
    void resend(knownEmail);
  }, [linkToken, knownEmail, resend]);

  if (status === "done") return (
    <AuthPage title={t("shell.page.verify.done")} lead={<span role="status">{t("shell.page.verify.credits")}</span>}>
      {signedIn ? <Button tone="dark" size="big" onClick={() => router.replace(`/p/${product.slug}`)}>{t("shell.page.verify.continue")}</Button> : <AuthButtonLink href={productHref(product.slug, "login")}>{t("shell.page.signIn")}</AuthButtonLink>}
    </AuthPage>);
  if (status === "checking") return <AuthPage title={t("shell.page.verify.confirming")}><p role="status" className="n-line"><Ring state="running" />{t("shell.page.verify.moment")}</p></AuthPage>;
  return (
    <AuthPage title={t("shell.page.verify.title")} lead={knownEmail ? t("shell.page.verify.leadTo", { email: knownEmail }) : t("shell.page.verify.lead")}
      foot={signedIn ? <AuthLink href={productHref(product.slug)}>{t("shell.page.verify.skip")}</AuthLink> : <AuthLink href={productHref(product.slug, "login")}>{t("shell.page.backToSignIn")}</AuthLink>}>
      {error && <Note tone="bad">{error}</Note>}
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void resend(knownEmail ?? email); }}>
        {!knownEmail && <Field label={t("shell.page.email")}><Input id="verify-email-address" type="email" autoComplete="email" placeholder="you@business.com" required value={email} onChange={(event) => setEmail(event.target.value)} /></Field>}
        <Button type="submit" tone="line" size="big">{t("shell.page.verify.resend")}</Button>
        {sent && <p role="status" className="n-lead">{t("shell.page.verify.resent")}</p>}
      </form>
      <More title={t("shell.page.verify.paste")}>
        <form className="n-stack" onSubmit={(event) => { event.preventDefault(); if (typedToken.trim()) void verify(typedToken.trim()); }}>
          <Field label={t("shell.page.verify.code")}><Input id="verify-email-token" autoComplete="one-time-code" value={typedToken} onChange={(event) => setTypedToken(event.target.value)} /></Field>
          <Button type="submit" tone="dark" size="big" disabled={!typedToken.trim()}>{t("shell.page.verify.confirm")}</Button>
        </form>
      </More>
    </AuthPage>);
}
