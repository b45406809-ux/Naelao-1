"use client";

import * as React from "react";
import { resetPassword } from "@/lib/productAccount";
import { useProduct } from "@/lib/product-context";
import { AuthButtonLink, AuthLink, AuthPage, failure, PasswordField, productHref } from "@/ui/auth/AuthPage";
import { Button, Field, Input, Note } from "@/ui/kit";
import { t } from "@/lib/i18n/screens/shell";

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
    catch (cause) { setError(failure(cause, t("shell.page.linkInvalid"))); } finally { setBusy(false); }
  }

  if (done) return <AuthPage title={t("shell.page.reset.changed")} lead={<span role="status">{t("shell.page.reset.signInNew")}</span>}><AuthButtonLink href={productHref(product.slug, "login")}>{t("shell.page.signIn")}</AuthButtonLink></AuthPage>;
  return (
    <AuthPage title={t("shell.page.reset.title")} lead={t("shell.page.reset.lead")} foot={<><AuthLink href={productHref(product.slug, "forgot-password")}>{t("shell.page.reset.newLink")}</AuthLink> {t("shell.auth.or")} <AuthLink href={productHref(product.slug, "login")}>{t("shell.page.reset.goBack")}</AuthLink></>}>
      <form className="n-stack" onSubmit={(event) => void submit(event)}>
        {!linkToken && <Field label={t("shell.page.reset.code")} hint={t("shell.page.reset.codeHint")}><Input id="reset-password-token" autoComplete="one-time-code" required value={typedToken} onChange={(event) => setTypedToken(event.target.value)} /></Field>}
        <PasswordField label={t("shell.page.reset.newPassword")} id="reset-password-new" autoComplete="new-password" minLength={8} placeholder={t("shell.page.passwordHint")} required value={password} onChange={(event) => setPassword(event.target.value)} />
        {error && <Note tone="bad">{error}</Note>}
        <Button type="submit" tone="dark" size="big" busy={busy}>{t("shell.page.reset.save")}</Button>
      </form>
    </AuthPage>);
}
