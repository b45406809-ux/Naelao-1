"use client";

import * as React from "react";
import Link from "next/link";
import { useProduct } from "@/lib/product-context";
import { resetPassword } from "@/lib/productAccount";
import { AuthField, AuthFrame } from "@/components/live/AuthFrame";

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
    <AuthFrame
      title="Choose a new password"
      sub="Reset links work once and expire after one hour."
      foot={<Link href={`/p/${product.slug}/login`}>Back to sign in</Link>}
    >
      <form onSubmit={handleSubmit}>
        {!token && (
          <AuthField
            id="reset-password-token"
            label="Reset token"
            type="text"
            autoComplete="one-time-code"
            placeholder="Paste the token from your reset link"
            required
            value={token}
            onChange={(event) => setToken(event.target.value)}
          />
        )}
        <AuthField
          id="reset-password-new"
          label="New password"
          type="password"
          autoComplete="new-password"
          minLength={8}
          placeholder="At least 8 characters"
          required
          value={newPassword}
          onChange={(event) => setNewPassword(event.target.value)}
        />
        {message && <p role="status" className="lau-ok">{message}</p>}
        {error && <p role="alert" className="lau-error">{error}</p>}
        <button type="submit" className="lau-btn" disabled={submitting}>
          {submitting ? "Updating…" : "Update password"}
        </button>
      </form>
    </AuthFrame>
  );
}
