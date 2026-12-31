"use client";

import * as React from "react";
import { requestPasswordReset } from "@/lib/productAccount";
import { useProduct } from "@/lib/product-context";
import { AuthLink, AuthPage, failure, productHref } from "@/ui/auth/AuthPage";
import { Button, Field, Input, Note } from "@/ui/kit";
import { t } from "@/lib/i18n/screens/shell";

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
    catch (cause) { setError(failure(cause, t("shell.page.forgot.failed"))); } finally { setBusy(false); }
  }

  const back = <AuthLink href={productHref(product.slug, "login")}>{t("shell.page.backToSignIn")}</AuthLink>;
  if (sent) return (
    <AuthPage title={t("shell.page.forgot.check")} lead={<span role="status">{t("shell.page.forgot.sent", { email })}</span>} foot={back}>
      <Button tone="line" size="big" onClick={() => setSent(false)}>{t("shell.page.forgot.other")}</Button>
    </AuthPage>);
  return (
    <AuthPage title={t("shell.page.forgot.title")} lead={t("shell.page.forgot.lead")} foot={back}>
      <form className="n-stack" onSubmit={(event) => void submit(event)}>
        <Field label={t("shell.page.email")}><Input id="forgot-password-email" type="email" autoComplete="email" placeholder="you@business.com" required value={email} onChange={(event) => setEmail(event.target.value)} /></Field>
        {error && <Note tone="bad">{error}</Note>}
        <Button type="submit" tone="dark" size="big" busy={busy}>{t("shell.page.forgot.send")}</Button>
      </form>
    </AuthPage>);
}
