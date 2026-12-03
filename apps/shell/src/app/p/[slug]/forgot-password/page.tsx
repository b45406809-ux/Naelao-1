"use client";

import * as React from "react";
import Link from "next/link";
import { useProduct } from "@/lib/product-context";
import { requestPasswordReset } from "@/lib/productAccount";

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
    <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24, background: "var(--bg)" }}>
      <section style={{ width: "100%", maxWidth: 400, padding: 28, border: "1px solid var(--border)", borderRadius: "var(--radius)", background: "var(--surface)", boxShadow: "var(--shadow-md)" }}>
        <h1 style={{ margin: "0 0 8px", color: product.brand_color ?? "var(--text)", fontFamily: "'DM Sans',sans-serif", fontSize: 24, fontWeight: 600 }}>Reset your password</h1>
        <p style={{ margin: "0 0 20px", color: "var(--text2)", fontSize: 13 }}>Enter your account email and we’ll send a reset link if it matches an account.</p>
        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <label htmlFor="forgot-password-email" style={{ display: "grid", gap: 5, color: "var(--text2)", fontSize: 12 }}>
            Email
            <input id="forgot-password-email" type="email" autoComplete="email" placeholder="name@example.com" required value={email} onChange={(event) => setEmail(event.target.value)} style={{ padding: "10px 12px", border: "1px solid var(--border)", borderRadius: 8, background: "var(--surface)", color: "var(--text)" }} />
          </label>
          {message && <p role="status" style={{ margin: 0, color: "var(--text2)", fontSize: 13 }}>{message}</p>}
          {error && <p role="alert" style={{ margin: 0, color: "#dc2626", fontSize: 13 }}>{error}</p>}
          <button type="submit" disabled={submitting} style={{ padding: "10px 12px", border: 0, borderRadius: 8, background: "var(--accent)", color: "white", fontWeight: 600 }}>{submitting ? "Sending…" : "Send reset link"}</button>
        </form>
        <p style={{ margin: "18px 0 0", textAlign: "center", fontSize: 12.5 }}><Link href={`/p/${product.slug}/login`} style={{ color: "var(--accent)" }}>Back to sign in</Link></p>
      </section>
    </main>
  );
}
