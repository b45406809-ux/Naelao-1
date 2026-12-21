// Shared test helper for mcp-hub platform-key calls. Naelao's own provider key (COMPOSIO_API_KEY,
// Pipedream OAuth client) is only used after its usage is reserved synchronously with the billing
// worker (master spec D11.M3.3: "failure to meter blocks the call" → 503 metering_unavailable).
// Fixtures that exercise the platform-key path must therefore bind a billing worker that accepts
// the usage event; a fixture without one is a stale fixture, not a regression.

/** A BILLING_WORKER binding that accepts every usage event (what a healthy billing worker returns). */
export function meteringBillingWorker(): Fetcher {
  const worker = {
    async fetch(request: Request): Promise<Response> {
      // Drain the body so the stub behaves like a real Fetcher (the caller cancels the response body).
      await request.text().catch(() => "");
      return Response.json({ ok: true });
    },
  };
  return worker as unknown as Fetcher;
}

/** A BILLING_WORKER binding that is down (returns 503), so platform-key calls must be denied. */
export function meteringBillingWorkerDown(): Fetcher {
  const worker = {
    async fetch(): Promise<Response> {
      return new Response("unavailable", { status: 503 });
    },
  };
  return worker as unknown as Fetcher;
}
