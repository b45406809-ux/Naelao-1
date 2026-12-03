"use client";

import * as React from "react";
import Link from "next/link";
import { useProduct } from "@/lib/product-context";
import { resetPassword } from "@/lib/productAccount";

export default function ResetPasswordPage() {
  const product = useProduct();
  const [token, setToken] = React.useState("");
  const [newPassword, setNewPassword] = React.useState("");
  const [message, setMessage] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  React.useEffect(() => {
    const url = new URL(window.location.href);
    const fragmentToken = new URLSearchParams(url.hash.slice(1)).get("token") ?? "";
    const queryToken = url.searchParams.get("token") ?? "";
    const resetToken = fragmentToken || queryToken;
    if (!resetToken) return;
    setToken(resetToken);
    url.searchParams.delete("token");
    url.hash = "";
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}`);
  }, []);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setMessage(null);
    setError(null);
    try {
      const result = await resetPassword(product.space_id, token.trim(), newPassword);
      setMessage(result.message);
      setNewPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "This reset link is invalid or has expired");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24, background: "var(--bg)" }}>
      <section style={{ width: "100%", maxWidth: 400, padding: 28, border: "1px solid var(--border)", borderRadius: "var(--radius)", background: "var(--surface)", boxShadow: "var(--shadow-md)" }}>
        <h1 style={{ margin: "0 0 8px", color: product.brand_color ?? "var(--text)", fontFamily: "'DM Sans',sans-serif", fontSize: 24, fontWeight: 600 }}>Choose a new password</h1>
        <p style={{ margin: "0 0 20px", color: "var(--text2)", fontSize: 13 }}>Reset links work once and expire after one hour.</p>
        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {!token && <label htmlFor="reset-password-token" style={{ display: "grid", gap: 5, color: "var(--text2)", fontSize: 12 }}>Reset token<input id="reset-password-token" type="text" autoComplete="one-time-code" placeholder="Paste the token from your reset link" required value={token} onChange={(event) => setToken(event.target.value)} style={{ padding: "10px 12px", border: "1px solid var(--border)", borderRadius: 8, background: "var(--surface)", color: "var(--text)" }} /></label>}
          <label htmlFor="reset-password-new" style={{ display: "grid", gap: 5, color: "var(--text2)", fontSize: 12 }}>New password<input id="reset-password-new" type="password" autoComplete="new-password" minLength={8} placeholder="At least 8 characters" required value={newPassword} onChange={(event) => setNewPassword(event.target.value)} style={{ padding: "10px 12px", border: "1px solid var(--border)", borderRadius: 8, background: "var(--surface)", color: "var(--text)" }} /></label>
          {message && <p role="status" style={{ margin: 0, color: "var(--text2)", fontSize: 13 }}>{message}</p>}
          {error && <p role="alert" style={{ margin: 0, color: "#dc2626", fontSize: 13 }}>{error}</p>}
          <button type="submit" disabled={submitting} style={{ padding: "10px 12px", border: 0, borderRadius: 8, background: "var(--accent)", color: "white", fontWeight: 600 }}>{submitting ? "Updating…" : "Update password"}</button>
        </form>
        <p style={{ margin: "18px 0 0", textAlign: "center", fontSize: 12.5 }}><Link href={`/p/${product.slug}/login`} style={{ color: "var(--accent)" }}>Back to sign in</Link></p>
      </section>
    </main>
  );
}
