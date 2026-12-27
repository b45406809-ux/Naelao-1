// D20.8.5: the webhook queue carries identifiers and the body only. The consumer loads the destination and the
// signing secret by subscription id at delivery time, and fails closed when the subscription is missing,
// tenant-mismatched, disabled or unopenable. Runs against the real 0016 webhook tables on node:sqlite.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deliverWebhook, enqueueWebhook, type WebhookQueueMessage } from "./index.js";
import { webhookDeliveryQueue, webhookSubscriptionLoader } from "./delivery-consumer.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const MIG = ["0016_webhook_subscriptions", "0364_event_subscriptions"]
  .map((name) => readFileSync(fileURLToPath(new URL(`../../../infra/migrations/${name}.sql`, import.meta.url)), "utf8")).join("\n");
const SEALED = "sealed:" + "fixture";
const OPENED = "whsec_" + "unit-test-value";

function sqliteD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(MIG);
  db.exec(`INSERT INTO webhook_subscriptions (id, space_id, tenant_id, url, events_json, secret, enabled)
    VALUES ('sub_on', 'space_1', 'tenant_1', 'https://8.8.8.8/hook', '["space.created"]', '${SEALED}', 1),
           ('sub_off', 'space_1', 'tenant_1', 'https://8.8.8.8/off', '["space.created"]', '${SEALED}', 0)`);
  db.exec(`INSERT INTO webhook_deliveries (id, subscription_id, event_type, payload_json, status, attempt_count, created_at)
    VALUES ('delivery_1', 'sub_on', 'space.created', '{}', 'pending', 0, '2026-12-16T00:00:00Z'),
           ('delivery_off', 'sub_off', 'space.created', '{}', 'pending', 0, '2026-12-16T00:00:00Z')`);
  const d1 = {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      return {
        bind(...args: unknown[]) {
          return {
            async run() { const r = stmt.run(...(args as never[])); return { success: true, meta: { changes: Number(r.changes) } }; },
            async all() { return { results: stmt.all(...(args as never[])) }; },
            async first() { return stmt.get(...(args as never[])) ?? null; },
          };
        },
      };
    },
  };
  return { db, d1: d1 as unknown as D1Database };
}

const openSecret = async (sealed: string) => {
  if (sealed !== SEALED) throw new Error("secret_unopenable");
  return OPENED;
};

const message = (over: Partial<WebhookQueueMessage> = {}): WebhookQueueMessage => ({
  type: "webhook_delivery",
  delivery_id: "delivery_1",
  subscription_id: "sub_on",
  tenant_id: "tenant_1",
  event_type: "space.created",
  payload: '{"id":"space_1"}',
  attempt: 1,
  ...over,
});

afterEach(() => { vi.unstubAllGlobals(); });

describe("D20.8.5 webhook delivery consumer", () => {
  it("enqueues a message that carries no destination URL and no signing secret", async () => {
    const { db, d1 } = sqliteD1();
    const sent: WebhookQueueMessage[] = [];
    const queue = { send: async (m: WebhookQueueMessage) => { sent.push(m); } };
    await enqueueWebhook(queue, d1, { id: "sub_on", space_id: "space_1", tenant_id: "tenant_1", url: "https://8.8.8.8/hook", events: [], secret: OPENED, enabled: true, created_at: "" } as never, "space.created", { id: "space_1" });
    expect(sent).toHaveLength(1);
    const wire = JSON.stringify(sent[0]);
    expect(wire).not.toContain("8.8.8.8");
    expect(wire).not.toContain(OPENED);
    expect(db.prepare("SELECT COUNT(*) AS n FROM webhook_deliveries WHERE status = 'pending'").get()).toEqual({ n: 3 });
  });

  it("loads the destination and opened secret by subscription id and tenant, and fails closed otherwise", async () => {
    const { d1 } = sqliteD1();
    const loader = webhookSubscriptionLoader(d1, openSecret);
    expect(await loader(message())).toEqual({ url: "https://8.8.8.8/hook", secret: OPENED, enabled: true });
    expect(await loader(message({ tenant_id: "tenant_2" }))).toBeNull();
    expect(await loader(message({ subscription_id: "sub_missing" }))).toBeNull();
    expect(await webhookSubscriptionLoader(d1, async () => { throw new Error("no key"); })(message())).toBeNull();
  });

  it("fails a delivery closed when the subscription is disabled, without a network call", async () => {
    const { db, d1 } = sqliteD1();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await deliverWebhook(message({ delivery_id: "delivery_off", subscription_id: "sub_off" }), { send: vi.fn() }, d1, webhookSubscriptionLoader(d1, openSecret));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(db.prepare("SELECT status FROM webhook_deliveries WHERE id = 'delivery_off'").get()).toEqual({ status: "failed" });
  });

  it("delivers with a signature built from the loaded secret and records the response", async () => {
    const { db, d1 } = sqliteD1();
    const fetchSpy = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    await deliverWebhook(message(), { send: vi.fn() }, d1, webhookSubscriptionLoader(d1, openSecret));
    const [, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)["X-Naelao-Signature"]).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(db.prepare("SELECT status, last_response_status FROM webhook_deliveries WHERE id = 'delivery_1'").get()).toEqual({ status: "delivered", last_response_status: 200 });
  });

  it("queue handler acks a delivered message, retries a transient failure, and acks an out-of-range attempt", async () => {
    const { d1 } = sqliteD1();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("ok", { status: 200 })));
    const good = { body: message(), ack: vi.fn(), retry: vi.fn() };
    await webhookDeliveryQueue({ messages: [good] }, { PLATFORM_DB: d1, WEBHOOKS_QUEUE: { send: vi.fn() } }, openSecret);
    expect(good.ack).toHaveBeenCalledTimes(1);
    expect(good.retry).not.toHaveBeenCalled();

    const broken = { PLATFORM_DB: { prepare() { throw new Error("d1_unavailable"); } } as unknown as D1Database, WEBHOOKS_QUEUE: { send: vi.fn() } };
    const transient = { body: message(), ack: vi.fn(), retry: vi.fn() };
    await webhookDeliveryQueue({ messages: [transient] }, broken, openSecret);
    expect(transient.retry).toHaveBeenCalledTimes(1);
    expect(transient.ack).not.toHaveBeenCalled();

    const outOfRange = { body: message({ attempt: 99 }), ack: vi.fn(), retry: vi.fn() };
    await webhookDeliveryQueue({ messages: [outOfRange] }, broken, openSecret);
    expect(outOfRange.ack).toHaveBeenCalledTimes(1);
    expect(outOfRange.retry).not.toHaveBeenCalled();
  });
});
