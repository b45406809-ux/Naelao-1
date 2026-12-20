// Cloudflare Pages serves dynamic routes only on the Edge runtime, and Next's built-in not-found
// page does not inherit the root layout's runtime, so next-on-pages refused "/_not-found".
export const runtime = "edge";

export default function NotFound() {
  return (
    <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column", gap: 8, padding: 24, textAlign: "center" }}>
      <h1 style={{ margin: 0 }}>Page not found</h1>
      <p style={{ color: "var(--text2)" }}>This page doesn’t exist or has moved.</p>
    </div>
  );
}
