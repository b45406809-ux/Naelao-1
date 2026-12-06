"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useProduct } from "@/lib/product-context";
import { useProductAuth } from "@/lib/auth-provider";
import { logIn, requestWhatsAppLogin, verifyWhatsAppLogin } from "@/lib/productAccount";
import { DeskDropLogin } from "@/components/DeskDropLogin";
import { BOT_COLORS } from "@/lib/bot-color";
import "@/app/live-pages.css";
import "@/app/live-pages-core-dash.css";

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
    const token = new URLSearchParams(window.location.search).get("wa_token");
    if (!token || !isHydrated || isAuthenticated) return;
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
    <div className="lp-page lp-login">
      <div className="lp-login-main">
        {product.logo_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={product.logo_url} alt={product.product_name} style={{ height: 32, alignSelf: "flex-start" }} />
        ) : (
          <span className="lp-login-brand" style={product.brand_color ? { color: product.brand_color } : undefined}>
            {product.product_name}
          </span>
        )}
        <div className="lp-login-form">
          <h1>Your crew is waiting</h1>
          <p className="lp-login-lede">Sign in to continue and see what your bots did while you were away.</p>
          <DeskDropLogin productId={product.space_id} />

          {product.whatsapp_login_available && <div className="lp-login-tabs">
            <button type="button" aria-pressed={mode === "password"} disabled={!isHydrated} onClick={() => { setMode("password"); setError(null); }}>Password</button>
            <button type="button" aria-pressed={mode === "whatsapp"} disabled={!isHydrated} onClick={() => { setMode("whatsapp"); setError(null); }}>WhatsApp</button>
          </div>}

          {mode === "password" ? <form onSubmit={handleSubmit}>
            <label htmlFor="login-email" className="lp-login-field">
              Email
              <input
                id="login-email"
                type="email"
                placeholder="name@example.com"
                disabled={!isHydrated}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </label>
            <label htmlFor="login-password" className="lp-login-field">
              Password
              <input
                id="login-password"
                type="password"
                placeholder="Enter your password"
                disabled={!isHydrated}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </label>
            {error && <div className="lp-login-error" role="alert">{error}</div>}
            <button type="submit" className="lp-btn lp-btn-primary lp-login-submit" disabled={submitting || !isHydrated}>
              {submitting ? "Signing in…" : "Sign in"}
            </button>
            <Link href={`/p/${product.slug}/forgot-password`} className="lp-login-forgot">
              Forgot password?
            </Link>
          </form> : <form onSubmit={handleWhatsApp}>
            <label htmlFor="login-whatsapp-phone" className="lp-login-field">
              WhatsApp phone number
              <input
                id="login-whatsapp-phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                placeholder="+27 82 123 4567"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                disabled={challengeSent || !isHydrated}
                required
              />
            </label>
            {challengeSent && <>
              <p className="lp-note" style={{ fontSize: 12.5 }}>Enter the 6-digit code sent on WhatsApp. You can also use the sign-in link in that message.</p>
              <label htmlFor="login-whatsapp-code" className="lp-login-field">
                6-digit code
                <input
                  id="login-whatsapp-code"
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
              </label>
            </>}
            {error && <div className="lp-login-error" role="alert">{error}</div>}
            <button type="submit" className="lp-btn lp-btn-primary lp-login-submit" disabled={submitting || !isHydrated || (challengeSent && code.length !== 6)}>
              {submitting ? "Please wait…" : challengeSent ? "Verify and sign in" : "Send WhatsApp code"}
            </button>
            {challengeSent && <button type="button" className="lp-btn" style={{ border: 0, background: "transparent", color: "var(--lp-muted)" }} onClick={() => { setChallengeSent(false); setCode(""); }}>Use another number</button>}
          </form>}

          <p className="lp-login-foot">
            Don&apos;t have an account?{" "}
            <Link href={`/p/${product.slug}/signup`}>
              Sign up
            </Link>
          </p>
        </div>
      </div>

      {/* Illustration of how the product works — no account data is shown before sign-in. */}
      <div className="lp-login-art" aria-hidden="true">
        <div className="lp-card">
          <span className="lp-label">While you were away</span>
          <span className="lp-login-art-line"><span className="lp-avatar" style={{ width: 22, height: 22, fontSize: 10, background: BOT_COLORS[2].hex }}>W</span>Finished work waits for you</span>
          <span className="lp-login-art-line"><span className="lp-avatar" style={{ width: 22, height: 22, fontSize: 10, background: BOT_COLORS[3].hex }}>R</span>Research lands as a brief</span>
          <span className="lp-login-art-line"><span className="lp-avatar" style={{ width: 22, height: 22, fontSize: 10, background: BOT_COLORS[1].hex }}>O</span>Orders wait for your OK</span>
        </div>
        <div className="lp-card">
          <span className="lp-login-art-line"><span className="lp-avatar" style={{ width: 26, height: 26, fontSize: 11, background: BOT_COLORS[3].hex }}>R</span><strong>Every bot shows its plan</strong></span>
          <span className="lp-login-steps">
            <span>✓ Read the brief</span>
            <span>✓ Gather what it needs</span>
            <strong>○ Ask you before spending</strong>
            <span style={{ color: "var(--lp-muted)" }}>○ Hand off to the next bot</span>
          </span>
        </div>
        <p className="lp-login-tagline">Bots that show their plan, ask before they spend, and work together like a real crew.</p>
      </div>
    </div>
  );
}
