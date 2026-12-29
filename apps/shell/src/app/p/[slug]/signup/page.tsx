"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useProductAuth } from "@/lib/auth-provider";
import { signUp } from "@/lib/productAccount";
import { useProduct } from "@/lib/product-context";
import { AuthLink, AuthPage, failure, PasswordField, productHref } from "@/ui/auth/AuthPage";
import { Button, Field, Input, Note } from "@/ui/kit";

export default function SignupPage() {
  const product = useProduct();
  const { setSession, isHydrated, isAuthenticated } = useProductAuth();
  const router = useRouter();
  const [name, setName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (isHydrated && isAuthenticated) router.replace(`/p/${product.slug}`);
  }, [isHydrated, isAuthenticated, product.slug, router]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      setSession(await signUp(product.space_id, email, password, name || undefined));
      router.replace(`/p/${product.slug}`);
    } catch (cause) { setError(failure(cause, "Your account could not be made. Try again.")); } finally { setBusy(false); }
  }

  return (
    <AuthPage title="Hire your first bot" lead="Make an account. It takes a minute." foot={<>Have an account? <AuthLink href={productHref(product.slug, "login")}>Sign in</AuthLink></>}>
      <form className="n-stack" onSubmit={(event) => void submit(event)}>
        <Field label="Name (optional)"><Input id="signup-name" autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} /></Field>
        <Field label="Email"><Input id="signup-email" type="email" autoComplete="email" placeholder="you@business.com" value={email} onChange={(event) => setEmail(event.target.value)} required /></Field>
        <PasswordField label="Password" id="signup-password" autoComplete="new-password" placeholder="At least 8 characters" minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} required />
        {error && <Note tone="bad">{error}</Note>}
        <Button type="submit" tone="dark" size="big" busy={busy} disabled={!isHydrated}>Create account</Button>
      </form>
    </AuthPage>);
}
