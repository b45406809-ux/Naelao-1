"use client";

import * as React from "react";
import Link from "next/link";
import { completeGoogleSignIn } from "@/lib/productAccount";
import "@/app/live-auth.css";

/** The one redirect address registered with Google; the product to return to is remembered in this tab. */
export default function GoogleCallbackPage() {
  const [error, setError] = React.useState<string | null>(null);
  const started = React.useRef(false);

  React.useEffect(() => {
    if (started.current) return;
    started.current = true;
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    const state = params.get("state");
    // The one-time code should not stay in the address bar or history.
    window.history.replaceState(window.history.state, "", window.location.pathname);
    if (!code || !state) {
      setError("Google sign-in was cancelled.");
      return;
    }
    completeGoogleSignIn(code, state)
      // A full load, so the product reads the new session from storage.
      .then((slug) => window.location.replace(`/p/${encodeURIComponent(slug)}`))
      .catch((err) => setError(err instanceof Error ? err.message : "Google sign-in failed"));
  }, []);

  // No product is known on this address, so the product sign-in frame cannot be used here.
  return (
    <main className="lau">
      <div className="lau-main">
        <div className="lau-form">
          <h1>Signing you in</h1>
          {error ? <p className="lau-error" role="alert">{error}</p> : <p className="lau-sub" role="status">Finishing your Google sign-in…</p>}
          <div className="lau-foot"><Link href="/">Back to the start</Link></div>
        </div>
      </div>
    </main>
  );
}
