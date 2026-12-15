"use client";


// This page lets a new user verify account ownership before signing in. It is reachable two ways:
// (1) the emailed link carries #token= (a URL fragment, so it is not sent in HTTP requests) and
// this page removes it from browser history before verifying;
// (2) either from the shell's "Verify now" banner or a stale/manually-typed token, a paste-in
// form covers the case where no link was ever sent. Deliberately NOT gated behind
// isAuthenticated — a person may open the emailed link on a different device/browser than the
// one they signed up on, and /end-users/verify-email itself is a public, token-based endpoint.

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { AuthField, AuthFrame } from "@/components/live/AuthFrame";
import { useProduct } from "@/lib/product-context";
import { useProductAuth, useSessionCredentials } from "@/lib/auth-provider";
import { verifyEmail, resendVerification } from "@/lib/productAccount";
import { getMe } from "@/lib/api";

type Status = "checking-token" | "idle" | "verifying" | "verified" | "error";

export default function VerifyEmailPage() {
  const product = useProduct();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { isHydrated, isAuthenticated } = useProductAuth();
  const [urlToken, setUrlToken] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<Status>("idle");
  const [message, setMessage] = React.useState<string | null>(null);
  const [manualToken, setManualToken] = React.useState("");
  const [resendEmail, setResendEmail] = React.useState("");
  const [knownEmail, setKnownEmail] = React.useState<string | null>(null);
  const [resendSent, setResendSent] = React.useState(false);

  const creds = useSessionCredentials();

  React.useEffect(() => {
    const url = new URL(window.location.href);
    const fragmentToken = new URLSearchParams(url.hash.slice(1)).get("token");
    const token = url.searchParams.get("token") ?? fragmentToken;
    if (!token) return;
    setStatus("checking-token");
    // Remove legacy query tokens as well as new fragment tokens before making the verification
    // request. New email links use fragments so proxies and request logs never receive the token.
    url.searchParams.delete("token");
    url.hash = "";
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}`);
    setUrlToken(token);
  }, [searchParams]);

  // If already signed in, pre-fill the resend email from the account's own profile — no need to
  // ask a signed-in user to retype the address they already gave at signup.
  React.useEffect(() => {
    if (!creds) return;
    getMe(product.space_id, creds).then((me) => {
      if (me.email) setKnownEmail(me.email);
    }).catch(() => {});
  }, [creds, product.space_id]);

  // Live-reported bug: landing here (from the layout banner's "Verify now" button, or a stale
  // bookmark — anything without ?token=) showed a passive "check your email" message with a
  // SEPARATE "Resend" button below it — someone who never noticed the original signup email (or
  // whose mail client buried a bare token string with no clickable link, before
  // PRODUCT_SHELL_URL was actually configured — see that var's own comment) had to realize a
  // second explicit click was needed, which several real users didn't. Landing here with a known
  // account and no token IS the request for a fresh email — fire it once automatically rather
  // than making that a second, easy-to-miss step. Guarded so this can't double-fire on React 18
  // StrictMode's dev-mode double-invoke (the same pattern this codebase already uses for "don't
  // bill/send twice" effects).
  const autoResendFiredRef = React.useRef(false);
  React.useEffect(() => {
    if (urlToken || !knownEmail || autoResendFiredRef.current) return;
    autoResendFiredRef.current = true;
    resendVerification(product.space_id, knownEmail).catch(() => {}).finally(() => setResendSent(true));
  }, [urlToken, knownEmail, product.space_id]);

  const runVerify = React.useCallback(async (token: string) => {
    setStatus("verifying");
    setMessage(null);
    try {
      await verifyEmail(product.space_id, token);
      setStatus("verified");
    } catch (err) {
      setStatus("error");
      setMessage(err instanceof Error ? err.message : "This verification link is invalid or has expired");
    }
  }, [product.space_id]);

  React.useEffect(() => {
    if (urlToken) runVerify(urlToken);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlToken]);

  async function handleManualSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!manualToken.trim()) return;
    await runVerify(manualToken.trim());
  }

  async function handleResend(e: React.FormEvent) {
    e.preventDefault();
    const target = knownEmail ?? resendEmail;
    if (!target) return;
    setResendSent(false);
    try {
      await resendVerification(product.space_id, target);
    } catch {
      // The endpoint never reveals whether the send actually succeeded (constant response by
      // design) — show the same confirmation regardless, matching that contract.
    } finally {
      setResendSent(true);
    }
  }

  const formProps = {
    manualToken,
    setManualToken,
    onManualSubmit: handleManualSubmit,
    knownEmail,
    resendEmail,
    setResendEmail,
    onResend: handleResend,
    resendSent,
  };

  return (
    <AuthFrame
      title="Verify your email"
      sub={
        status === "idle"
          ? knownEmail
            ? `We sent a verification link to ${knownEmail}. Click it, or paste the token below.`
            : "Check your email for a verification link, or paste the token below."
          : undefined
      }
      foot={
        isHydrated && isAuthenticated && status !== "verified" ? (
          <Link href={`/p/${product.slug}`} className="lau-link">
            Skip for now
          </Link>
        ) : undefined
      }
    >
      {(status === "checking-token" || status === "verifying") && (
        <p role="status" className="lau-note">Verifying…</p>
      )}

      {status === "verified" && (
        <div className="lau-accepted">
          <p role="status" className="lau-ok">
            Your email is verified. Your free starting credits are now available.
          </p>
          {isHydrated && isAuthenticated ? (
            <button type="button" className="lau-btn" onClick={() => router.replace(`/p/${product.slug}`)}>
              Continue to {product.product_name}
            </button>
          ) : (
            <Link href={`/p/${product.slug}/login`} className="lau-link">
              Sign in to continue →
            </Link>
          )}
        </div>
      )}

      {status === "error" && (
        <>
          <p role="alert" className="lau-error">{message}</p>
          <ManualAndResendForms {...formProps} />
        </>
      )}

      {status === "idle" && <ManualAndResendForms {...formProps} />}
    </AuthFrame>
  );
}

function ManualAndResendForms(props: {
  manualToken: string;
  setManualToken: (v: string) => void;
  onManualSubmit: (e: React.FormEvent) => void;
  knownEmail: string | null;
  resendEmail: string;
  setResendEmail: (v: string) => void;
  onResend: (e: React.FormEvent) => void;
  resendSent: boolean;
}) {
  return (
    <>
      <form onSubmit={props.onManualSubmit}>
        <AuthField
          id="verify-email-token"
          label="Verification token"
          type="text"
          placeholder="Paste verification token"
          value={props.manualToken}
          onChange={(e) => props.setManualToken(e.target.value)}
        />
        <button type="submit" className="lau-btn" disabled={!props.manualToken.trim()}>
          Verify
        </button>
      </form>

      <div className="lau-or">or</div>

      <form onSubmit={props.onResend}>
        {!props.knownEmail && (
          <AuthField
            id="verify-email-address"
            label="Email"
            type="email"
            placeholder="Your email"
            value={props.resendEmail}
            onChange={(e) => props.setResendEmail(e.target.value)}
          />
        )}
        <button type="submit" className="lau-btn lau-btn-ghost" disabled={!props.knownEmail && !props.resendEmail}>
          Resend verification email
        </button>
        {props.resendSent && (
          <p role="status" className="lau-note">
            If that account exists and isn&apos;t yet verified, a new link is on its way.
          </p>
        )}
      </form>
    </>
  );
}
