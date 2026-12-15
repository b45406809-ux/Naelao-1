"use client";

import * as React from "react";
import Link from "next/link";
import { useProduct } from "@/lib/product-context";
import { requestPasswordReset } from "@/lib/productAccount";
import { AuthField, AuthFrame } from "@/components/live/AuthFrame";

export default function ForgotPasswordPage() {
  const product = useProduct();
  const [email, setEmail] = React.useState("");
  const [message, setMessage] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setMessage(null);
    setError(null);
    try {
      const result = await requestPasswordReset(product.space_id, email);
      setMessage(result.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not request a reset link. Try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthFrame
      title="Reset your password"
      sub="Enter your account email and we’ll send a reset link if it matches an account."
      foot={<Link href={`/p/${product.slug}/login`}>Back to sign in</Link>}
    >
      <form onSubmit={handleSubmit}>
        <AuthField id="forgot-password-email" label="Email" type="email" autoComplete="email" placeholder="name@example.com" required value={email} onChange={(event) => setEmail(event.target.value)} />
        {message && <p role="status" className="lau-ok">{message}</p>}
        {error && <p role="alert" className="lau-error">{error}</p>}
        <button type="submit" className="lau-btn" disabled={submitting}>
          {submitting ? "Sending…" : "Send reset link"}
        </button>
      </form>
    </AuthFrame>
  );
}
