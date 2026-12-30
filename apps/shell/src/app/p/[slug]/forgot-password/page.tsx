"use client";

import * as React from "react";
import { requestPasswordReset } from "@/lib/productAccount";
import { useProduct } from "@/lib/product-context";
import { AuthLink, AuthPage, failure, productHref } from "@/ui/auth/AuthPage";
import { Button, Field, Input, Note } from "@/ui/kit";

export default function ForgotPasswordPage() {
  const product = useProduct();
  const [email, setEmail] = React.useState("");
  const [sent, setSent] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try { await requestPasswordReset(product.space_id, email); setSent(true); }
    catch (cause) { setError(failure(cause, "The link could not be sent. Try again.")); } finally { setBusy(false); }
  }

  const back = <AuthLink href={productHref(product.slug, "login")}>Back to sign in</AuthLink>;
  if (sent) return (
    <AuthPage title="Check your email" lead={<span role="status">If {email} has an account, the link is there now. It works for one hour.</span>} foot={back}>
      <Button tone="line" size="big" onClick={() => setSent(false)}>Use another email</Button>
    </AuthPage>);
  return (
    <AuthPage title="Reset your password" lead="We email you a link to set a new one." foot={back}>
      <form className="n-stack" onSubmit={(event) => void submit(event)}>
        <Field label="Email"><Input id="forgot-password-email" type="email" autoComplete="email" placeholder="you@business.com" required value={email} onChange={(event) => setEmail(event.target.value)} /></Field>
        {error && <Note tone="bad">{error}</Note>}
        <Button type="submit" tone="dark" size="big" busy={busy}>Send reset link</Button>
      </form>
    </AuthPage>);
}
