"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useProductAuth } from "@/lib/auth-provider";
import { consumeWhatsAppLoginLink } from "@/lib/product-login-link";
import { logIn, requestWhatsAppLogin, startGoogleSignIn, verifyWhatsAppLogin } from "@/lib/productAccount";
import { useProduct } from "@/lib/product-context";
import { AuthLink, AuthPage, failure, Or, PasswordField, productHref } from "@/ui/auth/AuthPage";
import { PhoneSignIn } from "@/ui/auth/PhoneSignIn";
import { Button, Field, Input, Note } from "@/ui/kit";
import { t } from "@/lib/i18n/screens/shell";

type Way = "password" | "phone" | "whatsapp" | "code";

export default function LoginPage() {
  const product = useProduct();
  const { setSession, isHydrated, isAuthenticated } = useProductAuth();
  const router = useRouter();
  const [way, setWay] = React.useState<Way>("password");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [phone, setPhone] = React.useState("");
  const [code, setCode] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<"google" | "form" | null>(null);

  React.useEffect(() => {
    if (isHydrated && isAuthenticated) router.replace(`/p/${product.slug}`);
  }, [isHydrated, isAuthenticated, product.slug, router]);

  const go = (next: Way) => { setError(null); setWay(next); };
  const run = async (kind: "google" | "form", work: () => Promise<void>, fallback: string) => {
    setError(null);
    setBusy(kind);
    try { await work(); } catch (cause) { setError(failure(cause, fallback)); } finally { setBusy(null); }
  };

  React.useEffect(() => {
    // Only once the stored session is read: the token must not be scrubbed before it can be used.
    if (!isHydrated) return;
    const { token, cleanHref } = consumeWhatsAppLoginLink(window.location.href);
    if (token) window.history.replaceState(window.history.state, "", cleanHref);
    if (!token || isAuthenticated) return;
    setWay("whatsapp");
    void run("form", async () => {
      setSession(await verifyWhatsAppLogin(product.space_id, { token }));
      router.replace(`/p/${product.slug}`);
    }, t("shell.page.login.linkExpired"));
  }, [isHydrated, isAuthenticated, product.space_id, product.slug, router, setSession]);

  const signedIn = async (session: ReturnType<typeof logIn>) => { setSession(await session); router.replace(`/p/${product.slug}`); };
  const sendCode = () => run("form", async () => { await requestWhatsAppLogin(product.space_id, phone); setWay("code"); }, t("shell.page.login.codeFailed"));
  const back = <div><Button icon="back" size="small" style={{ marginLeft: -10 }} onClick={() => go("password")}>{t("shell.back")}</Button></div>;
  const problem = error && <Note tone="bad">{error}</Note>;

  if (way === "phone") return (
    <AuthPage title={t("shell.page.login.phoneTitle")} lead={t("shell.page.login.phoneLead")} foot={<>{t("shell.page.login.neverLinked")} <button type="button" className="n-link" onClick={() => go("password")}>{t("shell.page.login.otherWay")}</button></>}>
      <PhoneSignIn productId={product.space_id} />
    </AuthPage>);

  if (way === "whatsapp") return (
    <AuthPage title={t("shell.page.login.whatsappTitle")} lead={t("shell.page.login.whatsappLead")}>
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void sendCode(); }}>
        <Field label={t("shell.page.login.whatsappNumber")}><Input id="login-whatsapp-phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="+27 82 123 4567" value={phone} onChange={(event) => setPhone(event.target.value)} disabled={!isHydrated} required /></Field>
        {problem}
        <Button type="submit" tone="dark" size="big" busy={busy === "form"} disabled={!isHydrated}>{t("shell.page.login.sendCode")}</Button>
      </form>
      {back}
    </AuthPage>);

  if (way === "code") return (
    <AuthPage title={t("shell.page.login.enterCode")} lead={t("shell.page.login.codeSent", { phone })}
      foot={<>{t("shell.page.login.noCode")} <button type="button" className="n-link" disabled={busy !== null} onClick={() => void sendCode()}>{t("shell.page.login.sendAgain")}</button><br />{t("shell.page.login.wrongNumber")} <button type="button" className="n-link" onClick={() => { setCode(""); go("whatsapp"); }}>{t("shell.page.login.useAnother")}</button></>}>
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void run("form", () => signedIn(verifyWhatsAppLogin(product.space_id, { phone, code })), t("shell.page.login.codeWrong")); }}>
        <Field label={t("shell.page.login.sixDigit")}><Input id="login-whatsapp-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} required style={{ letterSpacing: 6, fontSize: 18 }} /></Field>
        {problem}
        <Button type="submit" tone="dark" size="big" busy={busy === "form"} disabled={!isHydrated || code.length !== 6}>{t("shell.page.signIn")}</Button>
      </form>
    </AuthPage>);

  return (
    <AuthPage title={t("shell.page.login.title")} lead={t("shell.page.login.lead")} foot={<>{t("shell.page.login.newHere")} <AuthLink href={productHref(product.slug, "signup")}>{t("shell.page.login.createAccount")}</AuthLink></>}>
      <div className="n-stack" style={{ gap: 10 }}>
        <Button tone="dark" size="big" icon="phone" disabled={!isHydrated} onClick={() => go("phone")}>{t("shell.page.login.phoneTitle")}</Button>
        {product.google_login_available && <Button tone="line" size="big" icon="globe" busy={busy === "google"} disabled={busy !== null || !isHydrated} onClick={() => void run("google", () => startGoogleSignIn(product.space_id, product.slug), t("shell.page.login.googleRetry"))}>{t("shell.page.login.google")}</Button>}
      </div>
      <Or />
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void run("form", () => signedIn(logIn(product.space_id, email, password)), t("shell.page.login.failed")); }}>
        <Field label={t("shell.page.email")}><Input id="login-email" type="email" autoComplete="email" placeholder="you@business.com" disabled={!isHydrated} value={email} onChange={(event) => setEmail(event.target.value)} required /></Field>
        <PasswordField label={t("shell.page.password")} id="login-password" autoComplete="current-password" disabled={!isHydrated} value={password} onChange={(event) => setPassword(event.target.value)} required />
        {problem}
        <Button type="submit" tone="line" size="big" busy={busy === "form"} disabled={!isHydrated || busy !== null}>{t("shell.page.signIn")}</Button>
      </form>
      <div className="n-line">
        {product.whatsapp_login_available && <button type="button" className="n-link" disabled={!isHydrated} onClick={() => go("whatsapp")}>{t("shell.page.login.getCode")}</button>}
        <span className="n-push"><AuthLink href={productHref(product.slug, "forgot-password")}>{t("shell.page.login.forgot")}</AuthLink></span>
      </div>
    </AuthPage>);
}
