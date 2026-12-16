// D19.8.2 (T0-3, T0-4): analytics ingest validates against @naelao/analytics-schema.
// Unknown event types are dropped and counted (never written); PII in metadata is scrubbed.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import analyticsWorker, { queue } from "../../workers/analytics/src/index.js";
import {
  ANALYTICS_INGEST_EVENT_TYPES,
  isIngestEventType,
} from "../../packages/analytics-schema/src/index.js";

const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

function makeEnv() {
  const writeDataPoint = vi.fn();
  return {
    env: {
      ENVIRONMENT: "test",
      CF_ACCOUNT_ID: "acct",
      CF_ANALYTICS_API_TOKEN: "tok",
      ANALYTICS: { writeDataPoint },
      METRICS_CACHE: { get: vi.fn(), put: vi.fn() },
      PLATFORM_SECRET: "secret",
      PLATFORM_DB: {},
    },
    writeDataPoint,
  };
}

function post(body: unknown): Request {
  return new Request("https://analytics.naelao.com/events", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("analytics ingest — schema registry (D19.8.2, T0-3)", () => {
  it("drops and counts unknown event types in a batch, writing only known ones", async () => {
    const { env, writeDataPoint } = makeEnv();
    const res = await analyticsWorker.fetch(post({
      events: [
        { eventType: "message_sent", tenantId: "t1" },
        { eventType: "session.started", tenantId: "t1" }, // legacy dotted name, not in the ingest registry
        { eventType: "totally_made_up", tenantId: "t1" },
        { eventType: "rating_submitted", tenantId: "t1", rating: 5 },
      ],
    }), env as never, execCtx);
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; count: number; dropped: number };
    expect(body).toMatchObject({ ok: true, count: 2, dropped: 2 });
    expect(writeDataPoint).toHaveBeenCalledTimes(2);
    const written = writeDataPoint.mock.calls.map((c) => (c[0] as { indexes: string[] }).indexes[0]);
    expect(written).toEqual(["message_sent", "rating_submitted"]);
  });

  it("a single unknown event is never written to Analytics Engine", async () => {
    const { env, writeDataPoint } = makeEnv();
    const res = await analyticsWorker.fetch(post({ eventType: "session.started", tenantId: "t1" }), env as never, execCtx);
    const body = await res.json() as { count: number; dropped: number };
    expect(body).toMatchObject({ count: 0, dropped: 1 });
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it("the runtime registry matches the EventType union the contract test reads from events.ts", () => {
    const events = readFileSync(join(__dirname, "../../workers/analytics/src/events.ts"), "utf8");
    const union = [...(/export type EventType =([\s\S]*?);/.exec(events)?.[1] ?? "").matchAll(/"([a-z_]+)"/g)]
      .map((m) => m[1] as string)
      .sort();
    expect([...ANALYTICS_INGEST_EVENT_TYPES].sort()).toEqual(union);
    expect(isIngestEventType("user_erased")).toBe(true);
    expect(isIngestEventType("session.started")).toBe(false);
  });
});

describe("analytics ingest — PII scrub (D19.8.2, T0-4)", () => {
  it("replaces an email address in metadata values and drops email-named keys", async () => {
    const { env, writeDataPoint } = makeEnv();
    await analyticsWorker.fetch(post({
      eventType: "error",
      tenantId: "t1",
      metadata: { note: "contact alice@example.com soon", email: "bob@example.com" },
    }), env as never, execCtx);
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    const blob5 = (writeDataPoint.mock.calls[0]?.[0] as { blobs: string[] }).blobs[4] ?? "";
    expect(blob5).not.toContain("alice@example.com");
    expect(blob5).not.toContain("bob@example.com");
    expect(blob5).not.toContain("\"email\"");
    expect(blob5).toContain("[email]");
  });
});

describe("analytics queue — unknown types (D19.8.2, T0-3)", () => {
  it("acknowledges a well-formed unknown event type without retrying it forever", async () => {
    const writeDataPoint = vi.fn();
    const ack = vi.fn();
    const retry = vi.fn();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await queue({ messages: [{ body: { eventType: "session.started", tenantId: "t1" }, ack, retry }] } as never,
      { ANALYTICS: { writeDataPoint } } as never);
    warn.mockRestore();
    expect(writeDataPoint).not.toHaveBeenCalled();
    expect(ack).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
  });
});
