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
    }, "This sign-in link is invalid or has expired.");
  }, [isHydrated, isAuthenticated, product.space_id, product.slug, router, setSession]);

  const signedIn = async (session: ReturnType<typeof logIn>) => { setSession(await session); router.replace(`/p/${product.slug}`); };
  const sendCode = () => run("form", async () => { await requestWhatsAppLogin(product.space_id, phone); setWay("code"); }, "The code could not be sent. Try again.");
  const back = <div><Button icon="back" size="small" style={{ marginLeft: -10 }} onClick={() => go("password")}>Back</Button></div>;
  const problem = error && <Note tone="bad">{error}</Note>;

  if (way === "phone") return (
    <AuthPage title="Sign in from your phone" lead="Scan with a phone where Naelao is already in your chats, then say yes there." foot={<>Never linked a chat? <button type="button" className="n-link" onClick={() => go("password")}>Sign in another way</button></>}>
      <PhoneSignIn productId={product.space_id} />
    </AuthPage>);

  if (way === "whatsapp") return (
    <AuthPage title="Sign in with WhatsApp" lead="We send a code to the number your Space knows.">
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void sendCode(); }}>
        <Field label="WhatsApp number"><Input id="login-whatsapp-phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="+27 82 123 4567" value={phone} onChange={(event) => setPhone(event.target.value)} disabled={!isHydrated} required /></Field>
        {problem}
        <Button type="submit" tone="dark" size="big" busy={busy === "form"} disabled={!isHydrated}>Send code</Button>
      </form>
      {back}
    </AuthPage>);

  if (way === "code") return (
    <AuthPage title="Enter the code" lead={`Sent on WhatsApp to ${phone}. The link in that message works too.`}
      foot={<>No code yet? <button type="button" className="n-link" disabled={busy !== null} onClick={() => void sendCode()}>Send it again</button><br />Wrong number? <button type="button" className="n-link" onClick={() => { setCode(""); go("whatsapp"); }}>Use another</button></>}>
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void run("form", () => signedIn(verifyWhatsAppLogin(product.space_id, { phone, code })), "That code did not work. Try again."); }}>
        <Field label="6-digit code"><Input id="login-whatsapp-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} required style={{ letterSpacing: 6, fontSize: 18 }} /></Field>
        {problem}
        <Button type="submit" tone="dark" size="big" busy={busy === "form"} disabled={!isHydrated || code.length !== 6}>Sign in</Button>
      </form>
    </AuthPage>);

  return (
    <AuthPage title="Your crew is waiting" lead="Sign in to see what they did while you were away." foot={<>New here? <AuthLink href={productHref(product.slug, "signup")}>Create an account</AuthLink></>}>
      <div className="n-stack" style={{ gap: 10 }}>
        <Button tone="dark" size="big" icon="phone" disabled={!isHydrated} onClick={() => go("phone")}>Sign in from your phone</Button>
        {product.google_login_available && <Button tone="line" size="big" icon="globe" busy={busy === "google"} disabled={busy !== null || !isHydrated} onClick={() => void run("google", () => startGoogleSignIn(product.space_id, product.slug), "Google sign-in did not work. Try again.")}>Continue with Google</Button>}
      </div>
      <Or />
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void run("form", () => signedIn(logIn(product.space_id, email, password)), "Sign-in did not work. Try again."); }}>
        <Field label="Email"><Input id="login-email" type="email" autoComplete="email" placeholder="you@business.com" disabled={!isHydrated} value={email} onChange={(event) => setEmail(event.target.value)} required /></Field>
        <PasswordField label="Password" id="login-password" autoComplete="current-password" disabled={!isHydrated} value={password} onChange={(event) => setPassword(event.target.value)} required />
        {problem}
        <Button type="submit" tone="line" size="big" busy={busy === "form"} disabled={!isHydrated || busy !== null}>Sign in</Button>
      </form>
      <div className="n-line">
        {product.whatsapp_login_available && <button type="button" className="n-link" disabled={!isHydrated} onClick={() => go("whatsapp")}>Get a code on WhatsApp</button>}
        <span className="n-push"><AuthLink href={productHref(product.slug, "forgot-password")}>Forgot password?</AuthLink></span>
      </div>
    </AuthPage>);
}
