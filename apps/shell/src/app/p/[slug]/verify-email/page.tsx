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
    catch (cause) { setStatus("idle"); setError(failure(cause, "This link is invalid or has expired.")); }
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

  // The answer never says whether an email went out, so neither does this page.
  const resend = React.useCallback(async (address: string) => {
    setSent(false);
    await resendVerification(product.space_id, address).catch(() => {});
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
    <AuthPage title="Email confirmed" lead={<span role="status">Your free credits are in.</span>}>
      {signedIn ? <Button tone="dark" size="big" onClick={() => router.replace(`/p/${product.slug}`)}>Continue to Naelao</Button> : <AuthButtonLink href={productHref(product.slug, "login")}>Sign in</AuthButtonLink>}
    </AuthPage>);
  if (status === "checking") return <AuthPage title="Confirming your email"><p role="status" className="n-line"><Ring state="running" />One moment</p></AuthPage>;
  return (
    <AuthPage title="Confirm your email" lead={`Open the link we sent${knownEmail ? ` to ${knownEmail}` : " to your email"}. Your free credits arrive when you do.`}
      foot={signedIn ? <AuthLink href={productHref(product.slug)}>Skip for now</AuthLink> : <AuthLink href={productHref(product.slug, "login")}>Back to sign in</AuthLink>}>
      {error && <Note tone="bad">{error}</Note>}
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void resend(knownEmail ?? email); }}>
        {!knownEmail && <Field label="Email"><Input id="verify-email-address" type="email" autoComplete="email" placeholder="you@business.com" required value={email} onChange={(event) => setEmail(event.target.value)} /></Field>}
        <Button type="submit" tone="line" size="big">Resend verification email</Button>
        {sent && <p role="status" className="n-lead">If that account exists and isn&apos;t yet verified, a new link is on its way.</p>}
      </form>
      <More title="Paste a code instead">
        <form className="n-stack" onSubmit={(event) => { event.preventDefault(); if (typedToken.trim()) void verify(typedToken.trim()); }}>
          <Field label="Code from the email"><Input id="verify-email-token" autoComplete="one-time-code" value={typedToken} onChange={(event) => setTypedToken(event.target.value)} /></Field>
          <Button type="submit" tone="dark" size="big" disabled={!typedToken.trim()}>Confirm</Button>
        </form>
      </More>
    </AuthPage>);
}
