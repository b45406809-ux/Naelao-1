"use client";

import * as React from "react";
import { resetPassword } from "@/lib/productAccount";
import { useProduct } from "@/lib/product-context";
import { AuthButtonLink, AuthLink, AuthPage, failure, PasswordField, productHref } from "@/ui/auth/AuthPage";
import { Button, Field, Input, Note } from "@/ui/kit";

export default function ResetPasswordPage() {
  const product = useProduct();
  const [linkToken, setLinkToken] = React.useState("");
  const [typedToken, setTypedToken] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [done, setDone] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    const read = () => {
      const url = new URL(window.location.href);
      const token = new URLSearchParams(url.hash.slice(1)).get("token") || url.searchParams.get("token");
      if (!token) return;
      // Another link opened in this tab starts over.
      setLinkToken(token); setDone(false); setError(null);
      // The one-time token must not stay in the address bar or history.
      url.searchParams.delete("token");
      url.hash = "";
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}`);
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try { await resetPassword(product.space_id, (linkToken || typedToken).trim(), password); setPassword(""); setDone(true); }
    catch (cause) { setError(failure(cause, "This link is invalid or has expired.")); } finally { setBusy(false); }
  }

  if (done) return <AuthPage title="Password changed" lead={<span role="status">Sign in with your new password.</span>}><AuthButtonLink href={productHref(product.slug, "login")}>Sign in</AuthButtonLink></AuthPage>;
  return (
    <AuthPage title="Set a new password" lead="A reset link works once, for one hour." foot={<><AuthLink href={productHref(product.slug, "forgot-password")}>Get a new link</AuthLink> or <AuthLink href={productHref(product.slug, "login")}>go back to sign in</AuthLink></>}>
      <form className="n-stack" onSubmit={(event) => void submit(event)}>
        {!linkToken && <Field label="Code from your email" hint="Opening the link in the email fills this in for you."><Input id="reset-password-token" autoComplete="one-time-code" required value={typedToken} onChange={(event) => setTypedToken(event.target.value)} /></Field>}
        <PasswordField label="New password" id="reset-password-new" autoComplete="new-password" minLength={8} placeholder="At least 8 characters" required value={password} onChange={(event) => setPassword(event.target.value)} />
        {error && <Note tone="bad">{error}</Note>}
        <Button type="submit" tone="dark" size="big" busy={busy}>Save password</Button>
      </form>
    </AuthPage>);
}
