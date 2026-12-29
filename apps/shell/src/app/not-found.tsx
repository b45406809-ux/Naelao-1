import { AuthButtonLink, AuthPage } from "@/ui/auth/AuthPage";

// Cloudflare Pages serves dynamic routes only on the Edge runtime, and Next's built-in not-found
// page does not inherit the root layout's runtime, so next-on-pages refused "/_not-found".
export const runtime = "edge";

export default function NotFound() {
  return <AuthPage title="There is nothing here" lead="The address may be old, or mistyped."><AuthButtonLink href="/">Go home</AuthButtonLink></AuthPage>;
}
