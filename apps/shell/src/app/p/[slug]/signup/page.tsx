"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useProductAuth } from "@/lib/auth-provider";
import { signUp } from "@/lib/productAccount";
import { useProduct } from "@/lib/product-context";
import { AuthLink, AuthPage, failure, PasswordField, productHref } from "@/ui/auth/AuthPage";
import { Button, Field, Input, Note } from "@/ui/kit";
import { t } from "@/lib/i18n/screens/shell";

export default function SignupPage() {
  const product = useProduct();
  const { setSession, isHydrated, isAuthenticated } = useProductAuth();
  const router = useRouter();
  const [name, setName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (isHydrated && isAuthenticated) router.replace(`/p/${product.slug}`);
  }, [isHydrated, isAuthenticated, product.slug, router]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      setSession(await signUp(product.space_id, email, password, name || undefined));
      router.replace(`/p/${product.slug}`);
    } catch (cause) { setError(failure(cause, t("shell.page.signup.failed"))); } finally { setBusy(false); }
  }

  return (
    <AuthPage title={t("shell.page.signup.title")} lead={t("shell.page.signup.lead")} foot={<>{t("shell.page.signup.have")} <AuthLink href={productHref(product.slug, "login")}>{t("shell.page.signIn")}</AuthLink></>}>
      <form className="n-stack" onSubmit={(event) => void submit(event)}>
        <Field label={t("shell.page.signup.name")}><Input id="signup-name" autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} /></Field>
        <Field label={t("shell.page.email")}><Input id="signup-email" type="email" autoComplete="email" placeholder="you@business.com" value={email} onChange={(event) => setEmail(event.target.value)} required /></Field>
        <PasswordField label={t("shell.page.password")} id="signup-password" autoComplete="new-password" placeholder={t("shell.page.passwordHint")} minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} required />
        {error && <Note tone="bad">{error}</Note>}
        <Button type="submit" tone="dark" size="big" busy={busy} disabled={!isHydrated}>{t("shell.page.signup.create")}</Button>
      </form>
    </AuthPage>);
}
