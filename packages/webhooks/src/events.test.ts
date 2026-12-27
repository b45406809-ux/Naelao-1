// D20.8.6: T0-6…T0-11 on the real tables.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import {
  deliverWebhook, openSubscriptionSecret, publishEvent, sealSubscriptionSecret, signWebhookPayload, verifyWebhookSignature,
  webhookSubscriptionLoader, type WebhookQueueMessage,
} from "./index.js";

const migrations = ["0016_webhook_subscriptions", "0364_event_subscriptions"]
  .map((name) => readFileSync(fileURLToPath(new URL(`../../../infra/migrations/${name}.sql`, import.meta.url)), "utf8"));
const PLATFORM = "platform-secret";

async function setup(extra: { events?: string[]; project?: string | null } = {}) {
  const d1 = createFakeD1(migrations);
  d1.db.prepare("INSERT INTO webhook_subscriptions (id, space_id, tenant_id, url, events_json, secret, project_id) VALUES ('sub','space','tenant',?,?,?,?)")
    .run("https://hooks.example.com/x", JSON.stringify(extra.events ?? ["run.completed"]), await sealSubscriptionSecret(PLATFORM, "tenant", "one"), extra.project ?? null);
  const sent: WebhookQueueMessage[] = [];
  const queue = { send: async (message: WebhookQueueMessage) => { sent.push(message); } };
  const db = d1 as unknown as D1Database;
  const loader = webhookSubscriptionLoader(db, (sealed, tenant) => openSubscriptionSecret(PLATFORM, tenant, sealed));
  return { d1, db, sent, queue, loader };
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("event subscriptions", () => {
  it("queues one thin versioned delivery for a matching subscription only", async () => {
    const { db, sent, queue } = await setup({ project: "p1" });
    const input = { tenantId: "tenant", spaceId: "space", type: "run.completed" as const, projectId: "p1", runId: "r", sessionId: "s", agentId: "a" };
    expect(await publishEvent(db, queue, input)).toBe(1);
    expect(await publishEvent(db, queue, { ...input, projectId: "p2" })).toBe(0);
    expect(await publishEvent(db, queue, { ...input, type: "run.failed" })).toBe(0);
    expect(await publishEvent(db, queue, { ...input, tenantId: "other" })).toBe(0);
    const payload = JSON.parse(sent[0]!.payload) as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual(["agent_id", "created_at", "id", "project_id", "run_id", "schema", "session_id", "space_id", "type"]);
    expect(payload).toMatchObject({ schema: "naelao.event.v1", id: sent[0]!.delivery_id, type: "run.completed" });
    expect(JSON.stringify(sent[0])).not.toContain("one");
  });

  it("opens a sealed secret only for its own tenant", async () => {
    const sealed = await sealSubscriptionSecret(PLATFORM, "tenant", "s3cret");
    expect(sealed).not.toContain("s3cret");
    expect(await openSubscriptionSecret(PLATFORM, "tenant", sealed)).toBe("s3cret");
    await expect(openSubscriptionSecret(PLATFORM, "other", sealed)).rejects.toThrow();
  });

  it("signs with both secrets while a rotated one is still valid", async () => {
    const { d1, db, sent, queue, loader } = await setup();
    d1.db.prepare("UPDATE webhook_subscriptions SET previous_secret = secret, previous_secret_expires_at = ?, secret = ?")
      .run(new Date(Date.now() + 60_000).toISOString(), await sealSubscriptionSecret(PLATFORM, "tenant", "two"));
    const seen: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") seen.push((init.headers as Record<string, string>)["X-Naelao-Signature"]!);
      return new Response(JSON.stringify({ Status: 0, Answer: [{ type: 1, data: "93.184.216.34" }] }), { headers: { "content-type": "application/dns-json" } });
    }));
    await publishEvent(db, queue, { tenantId: "tenant", spaceId: "space", type: "run.completed" });
    expect(await deliverWebhook(sent[0]!, queue, db, loader)).toBe("delivered");
    expect(await verifyWebhookSignature(sent[0]!.payload, seen[0]!, "one")).toBe(true);
    expect(await verifyWebhookSignature(sent[0]!.payload, seen[0]!, "two")).toBe(true);
    expect(await verifyWebhookSignature(sent[0]!.payload, seen[0]!, "three")).toBe(false);
    expect(await verifyWebhookSignature("p", await signWebhookPayload("p", "one", Math.floor(Date.now() / 1000)), "one")).toBe(true);
  });

  it("delivers on the fourth attempt after three 500s, and switches off after three days of failures", async () => {
    const { d1, db, sent, queue, loader } = await setup();
    let posts = 0, status = 500;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return new Response(JSON.stringify({ Status: 0, Answer: [{ type: 1, data: "93.184.216.34" }] }));
      posts++;
      return new Response(null, { status: posts <= 3 ? status : 200 });
    }));
    await publishEvent(db, queue, { tenantId: "tenant", spaceId: "space", type: "run.completed" });
    for (let i = 0; i < 4; i++) await deliverWebhook(sent[i]!, queue, db, loader);
    expect(posts).toBe(4);
    expect(d1.db.prepare("SELECT status, attempt_count FROM webhook_deliveries").get()).toEqual({ status: "delivered", attempt_count: 4 });
    expect(d1.db.prepare("SELECT failing_since, failure_count FROM webhook_subscriptions").get()).toEqual({ failing_since: null, failure_count: 0 });
    d1.db.prepare("UPDATE webhook_subscriptions SET failing_since = ?").run(new Date(Date.now() - 4 * 86_400_000).toISOString());
    posts = 0;
    expect(await deliverWebhook(sent[0]!, queue, db, loader)).toBe("disabled");
    expect(d1.db.prepare("SELECT enabled, disabled_reason FROM webhook_subscriptions").get()).toEqual({ enabled: 0, disabled_reason: "failing_for_3_days" });
  });
});
