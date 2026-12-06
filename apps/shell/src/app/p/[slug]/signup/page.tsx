"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useProduct } from "@/lib/product-context";
import { useProductAuth } from "@/lib/auth-provider";
import { signUp } from "@/lib/productAccount";
import { AuthField, AuthFrame } from "@/components/live/AuthFrame";

export default function SignupPage() {
  const product = useProduct();
  const { setSession, isHydrated, isAuthenticated } = useProductAuth();
  const router = useRouter();
  const [displayName, setDisplayName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (isHydrated && isAuthenticated) router.replace(`/p/${product.slug}`);
  }, [isHydrated, isAuthenticated, product.slug, router]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const session = await signUp(product.space_id, email, password, displayName || undefined);
      setSession(session);
      router.replace(`/p/${product.slug}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign up failed");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthFrame
      title="Start your crew"
      sub="Create your account, then hire your first bot."
      foot={
        <>
          Already have an account? <Link href={`/p/${product.slug}/login`}>Sign in</Link>
        </>
      }
    >
      <form onSubmit={handleSubmit}>
        <AuthField id="signup-name" label="Name (optional)" type="text" autoComplete="name" placeholder="Your name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        <AuthField id="signup-email" label="Email" type="email" autoComplete="email" placeholder="you@business.com" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <AuthField
          id="signup-password"
          label="Password"
          type="password"
          autoComplete="new-password"
          placeholder="At least 8 characters"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          minLength={8}
          required
        />
        {error && <p className="lau-error" role="alert">{error}</p>}
        <button type="submit" className="lau-btn" disabled={!isHydrated || submitting}>
          {submitting ? "Creating account…" : "Create account"}
        </button>
      </form>
    </AuthFrame>
  );
}
