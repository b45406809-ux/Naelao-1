// D16.8.7 / D16.M8.3: a stored event is pushed to its consumers right away. The cron sweep remains
// the retry path, so a missing execution context must not fail the request.
import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { agentPortRoutes } from "./core/routes.js";

function env() {
  const db = {
    prepare: (sql: string) => ({
      bind: (..._values: unknown[]) => ({
        first: async () => {
          if (sql.includes("FROM agentport_services")) return { events_json: JSON.stringify(["mail.received"]) };
          if (sql.includes("SELECT id,account_id,event_type FROM agentport_events")) return { id: "evt_1", account_id: null, event_type: "mail.received" };
          return null;
        },
        all: async () => ({ results: [] }),
        run: async () => ({ meta: { changes: 1 } }),
      }),
    }),
    batch: async () => [],
  } as unknown as D1Database;
  return { PLATFORM_DB: db, PLATFORM_SECRET: "platform-secret-value-0123456789", AGENTPORT_JWT_SECRET: "jwt-test-secret" };
}

async function postEvent(ctx?: { waitUntil(promise: Promise<unknown>): void }) {
  const bindings = env();
  const tenantId = "tenant-1";
  const request = new Request("https://agentport.test/events", {
    method: "POST",
    headers: { "content-type": "application/json", "x-agentport-tenant-id": tenantId, "x-agentport-internal-token": await mintInternalToken(bindings.PLATFORM_SECRET, tenantId) },
    body: JSON.stringify({ serviceId: "mail", eventType: "mail.received", providerEventId: "provider-1" }),
  });
  return agentPortRoutes.fetch(request, bindings as never, ctx as never);
}

describe("D16.8.7 event push", () => {
  it("hands the consumer wake-up to waitUntil when an event is stored", async () => {
    const waitUntil = vi.fn();
    const response = await postEvent({ waitUntil });
    expect(response.status).toBe(202);
    expect(waitUntil).toHaveBeenCalledOnce();
  });

  it("still accepts the event when no execution context is available", async () => {
    const response = await postEvent(undefined);
    expect(response.status).toBe(202);
  });
});
