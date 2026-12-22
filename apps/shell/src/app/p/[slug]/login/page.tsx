"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useProduct } from "@/lib/product-context";
import { useProductAuth } from "@/lib/auth-provider";
import { logIn, requestWhatsAppLogin, startGoogleSignIn, verifyWhatsAppLogin } from "@/lib/productAccount";
import { DeskDropLogin } from "@/components/DeskDropLogin";
import { AuthField, AuthFrame } from "@/components/live/AuthFrame";
import { consumeWhatsAppLoginLink } from "@/lib/product-login-link";

export default function LoginPage() {
  const product = useProduct();
  const { setSession, isHydrated, isAuthenticated } = useProductAuth();
  const router = useRouter();
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const [mode, setMode] = React.useState<"password" | "whatsapp">("password");
  const [phone, setPhone] = React.useState("");
  const [code, setCode] = React.useState("");
  const [challengeSent, setChallengeSent] = React.useState(false);

  React.useEffect(() => {
    if (isHydrated && isAuthenticated) router.replace(`/p/${product.slug}`);
  }, [isHydrated, isAuthenticated, product.slug, router]);

  React.useEffect(() => {
    // Wait for product-session hydration before removing the fragment: otherwise the token could
    // be scrubbed before this effect is allowed to submit it.
    if (!isHydrated) return;
    const { token, cleanHref } = consumeWhatsAppLoginLink(window.location.href);
    if (token) window.history.replaceState(window.history.state, "", cleanHref);
    if (!token || isAuthenticated) return;
    setMode("whatsapp");
    setSubmitting(true);
    verifyWhatsAppLogin(product.space_id, { token })
      .then((session) => {
        setSession(session);
        router.replace(`/p/${product.slug}`);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "This sign-in link is invalid or expired"))
      .finally(() => setSubmitting(false));
  }, [isHydrated, isAuthenticated, product.space_id, product.slug, router, setSession]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const session = await logIn(product.space_id, email, password);
      setSession(session);
      router.replace(`/p/${product.slug}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign in failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleWhatsApp(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (!challengeSent) {
        await requestWhatsAppLogin(product.space_id, phone);
        setChallengeSent(true);
      } else {
        const session = await verifyWhatsAppLogin(product.space_id, { phone, code });
        setSession(session);
        router.replace(`/p/${product.slug}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "WhatsApp sign in failed");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthFrame
      title="Your crew is waiting"
      sub="Sign in to continue. Your bots kept working while you were away."
      foot={
        <>
          New here? <Link href={`/p/${product.slug}/signup`}>Sign up</Link>
        </>
      }
    >
      <div className="lau-deskdrop">
        <DeskDropLogin productId={product.space_id} />
      </div>
      <div className="lau-or">or</div>

      {product.google_login_available && (
        <>
          <button
            type="button"
            className="lau-btn lau-btn-quiet"
            disabled={submitting || !isHydrated}
            onClick={() => {
              setError(null);
              setSubmitting(true);
              startGoogleSignIn(product.space_id, product.slug).catch((err) => {
                setError(err instanceof Error ? err.message : "Google sign-in failed");
                setSubmitting(false);
              });
            }}
          >
            Continue with Google
          </button>
          <div className="lau-or">or</div>
        </>
      )}

      {product.whatsapp_login_available && (
        <div className="lau-tabs" role="group" aria-label="Sign-in method">
          <button type="button" aria-pressed={mode === "password"} disabled={!isHydrated} onClick={() => { setMode("password"); setError(null); }}>
            Password
          </button>
          <button type="button" aria-pressed={mode === "whatsapp"} disabled={!isHydrated} onClick={() => { setMode("whatsapp"); setError(null); }}>
            WhatsApp
          </button>
        </div>
      )}

      {mode === "password" ? (
        <form onSubmit={handleSubmit}>
          <AuthField
            id="login-email"
            label="Email"
            type="email"
            autoComplete="email"
            placeholder="you@business.com"
            disabled={!isHydrated}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
          <AuthField
            id="login-password"
            label="Password"
            type="password"
            autoComplete="current-password"
            placeholder="Enter your password"
            disabled={!isHydrated}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          {error && <p className="lau-error" role="alert">{error}</p>}
          <button type="submit" className="lau-btn" disabled={submitting || !isHydrated}>
            {submitting ? "Signing in…" : "Sign in"}
          </button>
          <Link href={`/p/${product.slug}/forgot-password`} className="lau-link">
            Forgot password?
          </Link>
        </form>
      ) : (
        <form onSubmit={handleWhatsApp}>
          <AuthField
            id="login-whatsapp-phone"
            label="WhatsApp phone number"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            placeholder="+27 82 123 4567"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            disabled={challengeSent || !isHydrated}
            required
          />
          {challengeSent && (
            <>
              <p className="lau-note">Enter the 6-digit code sent on WhatsApp. You can also use the sign-in link in that message.</p>
              <AuthField
                id="login-whatsapp-code"
                label="6-digit code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                placeholder="6-digit code"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                required
                style={{ letterSpacing: 4 }}
              />
            </>
          )}
          {error && <p className="lau-error" role="alert">{error}</p>}
          <button type="submit" className="lau-btn" disabled={submitting || !isHydrated || (challengeSent && code.length !== 6)}>
            {submitting ? "Please wait…" : challengeSent ? "Verify and sign in" : "Send WhatsApp code"}
          </button>
          {challengeSent && (
            <button type="button" className="lau-btn lau-btn-quiet" onClick={() => { setChallengeSent(false); setCode(""); }}>
              Use another number
            </button>
          )}
        </form>
      )}
    </AuthFrame>
  );
}
