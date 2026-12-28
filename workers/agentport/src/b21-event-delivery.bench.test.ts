// B21 (spec D16): 1,000 AgentPort events with 20 % of webhook pushes failing. Run in full with B21_EVENTS=1000.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { agentPortRoutes } from "./core/routes.js";
import { deliverEventNotifications } from "./notifications.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const EVENTS = Number(process.env.B21_EVENTS ?? 100);

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE agentport_organizations(id TEXT PRIMARY KEY,name TEXT NOT NULL,owner_developer_id TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)");
  db.exec("CREATE TABLE spaces(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,created_by TEXT)");
  db.exec("CREATE TABLE agent_email_addresses(address_hash TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,agent_id TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL)");
  db.exec("CREATE TABLE project_agent_email_addresses(address_hash TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,space_id TEXT NOT NULL,agent_id TEXT NOT NULL,project_id TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL)");
  db.exec(readFileSync(new URL("../../../infra/migrations/0158_agentport_registry.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../../../infra/migrations/0161_agentport_channels_threads.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../../../infra/migrations/0162_agentport_signed_identity.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../../../infra/migrations/0163_agentport_provider_auth.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../../../infra/migrations/0164_agentport_channel_message_refs.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../../../infra/migrations/0229_agentport_sender_principal_refs.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../../../infra/migrations/0167_agentport_apps_capabilities.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../../../infra/migrations/0168_agentport_client_neutral_host_resources.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../../../infra/migrations/0169_agentport_email_accounts.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../../../infra/migrations/0171_agentport_event_notifications.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../../../infra/migrations/0299_agentport_naelao_email_link.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../../../infra/migrations/0307_agentport_outcome_receipts.sql", import.meta.url), "utf8"));
  const platformDb = { prepare(sql: string) {
    let values: unknown[] = [];
    const statement = {
      bind(...args: unknown[]) { values = args; return statement; },
      async run() { const result = db.prepare(sql).run(...(values as never[])); return { success: true, meta: { changes: Number(result.changes ?? 0) } }; },
      async first<T>() { return db.prepare(sql).get(...(values as never[])) as T | undefined; },
      async all<T>() { return { success: true, results: db.prepare(sql).all(...(values as never[])) as T[] }; },
    };
    return statement;
  }, async batch(statements: Array<{ run(): Promise<unknown> }>) { const results = []; for (const statement of statements) results.push(await statement.run()); return results; } };
  return { db, platformDb };
}

describe("B21 AgentPort event delivery", () => {
  it(`loses none of ${EVENTS} events when 1 push in 5 fails`, async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { db, platformDb } = fixture();
      const secret = "platform-secret-value-0123456789", jwt = "agentport-signing-secret-that-is-at-least-thirty-two-bytes";
      // A new token each call: the simulated clock runs past a token's lifetime.
      const headers = async () => ({ "content-type": "application/json", "x-agentport-tenant-id": "tenant-a",
        "x-agentport-internal-token": await mintInternalToken(secret, "tenant-a"), "x-agentport-actor-role": "client_system" });
      const env = { PLATFORM_SECRET: secret, AGENTPORT_JWT_SECRET: jwt, PLATFORM_DB: platformDb } as never;
      const call = async (path: string, body: unknown) => (await agentPortRoutes.fetch(
        new Request(`https://agentport.test${path}`, { method: "POST", headers: await headers(), body: JSON.stringify(body) }), env)).json() as Promise<Record<string, never>>;
      await call("/services", { id: "mail", name: "Mail", type: "managed", accountModels: ["agent_native"], capabilities: ["email.read"],
        events: ["message.received"], connectionPurpose: "agent_resource" });
      const { agent } = await call("/agents", { principalId: "org-a", principalType: "organization", createdBy: "tenant-a", hostPlatform: "external" }) as unknown as { agent: { id: string } };
      const sub = await call("/events/subscriptions", { agentId: agent.id, serviceId: "mail", eventType: "message.received", deliveryMode: "webhook",
        consumerGroup: "bench", routing: { webhookUrl: "https://receiver.example.com/events" } });
      expect(sub).toHaveProperty("subscription");

      let attempts = 0, failed = 0;
      const arrived = new Map<string, number>();
      const receiver = (async (_url: unknown, init: RequestInit) => {
        if (attempts++ % 5 === 0) { failed += 1; return new Response("", { status: 503 }); }
        const event = JSON.parse(init.body as string) as { id: string };
        // The runtime takes the event when signalled, as a real consumer does; otherwise it is signalled again.
        await call(`/events/${event.id}/claim`, { agentId: agent.id, consumerId: "bench-runtime" });
        const done = await call(`/events/${event.id}/ack`, { agentId: agent.id, consumerId: "bench-runtime", result: "delivered" }) as unknown as { status?: string };
        if (done.status === "delivered" && !arrived.has(event.id)) arrived.set(event.id, Date.now());
        return new Response("");
      }) as typeof fetch;
      const noPause = async () => {};
      const delivery = { PLATFORM_DB: platformDb as never, AGENTPORT_JWT_SECRET: jwt };

      const published = new Map<string, number>();
      for (let n = 0; n < EVENTS; n += 1) {
        const { id } = await call("/events", { serviceId: "mail", eventType: "message.received", providerEventId: `p-${n}` }) as unknown as { id: string };
        published.set(id, Date.now());
        await deliverEventNotifications(delivery, receiver, noPause); // the push on arrival
      }
      // The minute cron retries what failed. A receiver that got the signal is signalled again until it claims, so
      // the loop ends on arrival, not on an empty queue.
      for (let minute = 0; minute < 120 && arrived.size < EVENTS; minute += 1) {
        vi.advanceTimersByTime(60_000);
        await deliverEventNotifications(delivery, receiver);
      }

      const waits = [...published].map(([id, at]) => (arrived.get(id) ?? Number.POSITIVE_INFINITY) - at).sort((a, b) => a - b);
      const at = (q: number) => waits[Math.min(waits.length - 1, Math.floor(q * waits.length))]!;
      console.log(JSON.stringify({ bench: "B21", events: EVENTS, pushes: attempts, failed, lost: EVENTS - arrived.size, p50_ms: at(0.5), p95_ms: at(0.95) }));
      expect(arrived.size).toBe(EVENTS);
      // Brief failures are retried at once, so the spec's p95 of 5 s holds here. A receiver that stays down
      // still waits for the minute cron.
      expect(at(0.95)).toBeLessThanOrEqual(5_000);
      db.close();
    } finally { vi.useRealTimers(); }
  }, 300_000);
});
