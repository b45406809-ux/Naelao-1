/**
 * Naelao Analytics Worker — Phase 8: Analytics + Observability
 *
 * Gap IDs fulfilled:
 *   G-H01  CF Analytics Engine write path (writeEvent)
 *   G-H02  Analytics query (space / tenant / platform metrics via REST API)
 *   G-H03  KV metrics cache (5-min TTL per space/tenant)
 *   G-H04  Queue consumer — drain analytics event queue into Analytics Engine
 *
 * Routing note: The router worker should forward /analytics/* and /metrics/*
 * requests to this worker via an ANALYTICS_WORKER service binding.
 * e.g.  fetch(env.ANALYTICS_WORKER, request)  for paths matching the above.
 *
 * Two modes:
 *   1. Ingest  — POST /events  (internal, service-binding-only — no JWT)
 *   2. Query   — GET  /metrics/space/:spaceId
 *               GET  /metrics/tenant
 *               GET  /metrics/platform  (admin, requires x-naelao-role: owner)
 */

import { errorLabel } from "@naelao/http";
import { Hono } from "hono";
import { errorResponse, requestId, requireInternalHmac } from "@naelao/http";
import { type AnalyticsEvent, writeEvent } from "./events.js";
import {
  getPlatformMetrics,
  getRuntimeEconomicsMetrics,
  getSpaceMetrics,
  getTenantMetrics,
} from "./query.js";
import { traceHandlers, entryTrace, runWithTrace } from "../../../packages/tracing/src/index.js";

// ── Environment ───────────────────────────────────────────────────────────────

export interface AnalyticsEnv {
  ENVIRONMENT: string;
  CF_ACCOUNT_ID: string;
  CF_ANALYTICS_API_TOKEN: string;
  ANALYTICS: AnalyticsEngineDataset;
  METRICS_CACHE: KVNamespace;
  /** WS-7 (audit plan): /metrics/space/:spaceId had no auth at all (not even the header-trust
   *  check every other internal worker had before its own HMAC hardening) and its cache key
   *  didn't fold in tenantId — any caller reaching this worker with a spaceId it didn't own could
   *  read another tenant's cached metrics for up to 5 minutes. Gated with the same
   *  requireInternalHmac convention + a real ownership check against PLATFORM_DB. */
  PLATFORM_SECRET: string;
  PLATFORM_DB: D1Database;
}

async function verifySpaceOwnership(db: D1Database, spaceId: string, tenantId: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 FROM spaces s JOIN orgs o ON o.id = s.tenant_id AND o.status = 'active'
              WHERE s.id = ? AND s.tenant_id = ? AND s.status = 'active'`)
    .bind(spaceId, tenantId)
    .first();
  return row !== null;
}

async function verifyActiveTenant(db: D1Database, tenantId: string): Promise<boolean> {
  const row = await db.prepare("SELECT 1 FROM orgs WHERE id = ? AND status = 'active'").bind(tenantId).first();
  return row !== null;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Parse and validate a period query param. Allowed: 7, 30, 90. Default: 30. */
function parsePeriod(raw: string | null): number {
  const n = parseInt(raw ?? "30", 10);
  if (n === 7 || n === 30 || n === 90) return n;
  return 30;
}

/**
 * Write a batch of events to Analytics Engine (D19.8.2). Validation goes through
 * @naelao/analytics-schema: unknown event types are dropped and counted, malformed entries are
 * skipped and counted, and metadata is PII-scrubbed before the write.
 */
function writeBatch(
  dataset: AnalyticsEngineDataset,
  events: unknown[]
): { written: number; unknown: number; malformed: number; failed: number } {
  const tally = { written: 0, unknown: 0, malformed: 0, failed: 0 };
  for (const raw of events) {
    try {
      const kind = writeEvent(dataset, raw as AnalyticsEvent);
      if (kind === "accept") tally.written++;
      else if (kind === "unknown_event_type") tally.unknown++;
      else tally.malformed++;
    } catch {
      // Never fail the caller due to analytics; a failed write is counted, not reported as written.
      tally.failed++;
    }
  }
  return tally;
}

// G-A11: Validate required secrets at startup
function validateEnv(env: AnalyticsEnv): void {
  const required = ["CF_ACCOUNT_ID", "CF_ANALYTICS_API_TOKEN"] as const;
  for (const key of required) {
    if (!env[key]) throw new Error(`Missing required secret: ${key}`);
  }
}

// ── Hono app ──────────────────────────────────────────────────────────────────

const app = new Hono<{ Bindings: AnalyticsEnv }>();
app.use("*", requestId);
app.use("*", async (c, next) => { validateEnv(c.env); await next(); });
app.get("/health", c => c.json({ status: "ok", service: "analytics", env: c.env.ENVIRONMENT }));

// ── POST /events ──────────────────────────────────────────────────────────────
// Internal ingest endpoint — no JWT auth required.
// Called by other workers via CF service binding.
// Accepts a single AnalyticsEvent or { events: AnalyticsEvent[] } (batch ≤100).
app.post("/events", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    // If the caller sends malformed JSON, return OK to avoid blocking them
    return c.json({ ok: true, count: 0 });
  }

  let tally: { written: number; unknown: number; malformed: number; failed: number };

  if (
    body !== null &&
    typeof body === "object" &&
    "events" in (body as object)
  ) {
    // Batch mode
    const batch = (body as { events: unknown }).events;
    const events = Array.isArray(batch) ? batch.slice(0, 100) : [];
    tally = writeBatch(c.env.ANALYTICS, events);
  } else {
    // Single event mode
    tally = writeBatch(c.env.ANALYTICS, [body]);
  }

  return c.json({ ok: true, count: tally.written, dropped: tally.unknown, malformed: tally.malformed, failed: tally.failed });
});

// ── GET /metrics/space/:spaceId ───────────────────────────────────────────────
// Gated with requireInternalHmac (WS-7) — this worker is never directly reachable
// (workers_dev = false) but had no verification of its own before this pass.
// Cached in METRICS_CACHE for 5 minutes, keyed per-tenant so one tenant's cache entry can
// never be served back to a different tenant querying the same spaceId.
app.get("/metrics/space/:spaceId", requireInternalHmac((c) => (c.env as unknown as AnalyticsEnv).PLATFORM_SECRET), async (c) => {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!tenantId) {
    return c.json(
      { error_code: "unauthorized", message: "Missing x-naelao-tenant-id header" },
      401
    );
  }

  const spaceId = c.req.param("spaceId");
  const owns = await verifySpaceOwnership(c.env.PLATFORM_DB, spaceId, tenantId);
  if (!owns) {
    return c.json({ error_code: "not_found", message: "Space not found" }, 404);
  }
  const period = parsePeriod(new URL(c.req.url).searchParams.get("period"));

  const cacheKey = `metrics:space:${tenantId}:${spaceId}:${period}`;
  const cached = await c.env.METRICS_CACHE.get(cacheKey, "text");
  if (cached) {
    return new Response(cached, {
      headers: {
        "Content-Type": "application/json",
        "X-Cache": "HIT",
      },
    });
  }

  const accountId = c.env.CF_ACCOUNT_ID;
  const apiToken = c.env.CF_ANALYTICS_API_TOKEN;

  if (!accountId || !apiToken) {
    return c.json(
      {
        error_code: "configuration_error",
        message: "CF_ACCOUNT_ID and CF_ANALYTICS_API_TOKEN must be configured",
      },
      503
    );
  }

  const metrics = await getSpaceMetrics(
    accountId,
    apiToken,
    spaceId,
    tenantId,
    period
  );

  const body = JSON.stringify(metrics);
  // Cache for 5 minutes (300s)
  await c.env.METRICS_CACHE.put(cacheKey, body, { expirationTtl: 300 });

  return new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "X-Cache": "MISS",
    },
  });
});

// ── GET /metrics/tenant ───────────────────────────────────────────────────────
// Gated with requireInternalHmac (D19.8.1, T0-5): the tenant header alone was trusted before,
// so any caller that could reach this worker could read any tenant's metrics by naming it.
// Cached in METRICS_CACHE for 5 minutes.
app.get("/metrics/tenant", requireInternalHmac((c) => (c.env as unknown as AnalyticsEnv).PLATFORM_SECRET), async (c) => {
  const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
  if (!tenantId) {
    return c.json(
      { error_code: "unauthorized", message: "Missing x-naelao-tenant-id header" },
      401
    );
  }

  if (!(await verifyActiveTenant(c.env.PLATFORM_DB, tenantId))) {
    return c.json({ error_code: "not_found", message: "Tenant not found" }, 404);
  }

  const period = parsePeriod(new URL(c.req.url).searchParams.get("period"));
  const cacheKey = `metrics:tenant:${tenantId}:${period}`;

  const cached = await c.env.METRICS_CACHE.get(cacheKey, "text");
  if (cached) {
    return new Response(cached, {
      headers: {
        "Content-Type": "application/json",
        "X-Cache": "HIT",
      },
    });
  }

  const accountId = c.env.CF_ACCOUNT_ID;
  const apiToken = c.env.CF_ANALYTICS_API_TOKEN;

  if (!accountId || !apiToken) {
    return c.json(
      {
        error_code: "configuration_error",
        message: "CF_ACCOUNT_ID and CF_ANALYTICS_API_TOKEN must be configured",
      },
      503
    );
  }

  const metrics = await getTenantMetrics(accountId, apiToken, tenantId, period);

  const body = JSON.stringify(metrics);
  await c.env.METRICS_CACHE.put(cacheKey, body, { expirationTtl: 300 });

  return new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "X-Cache": "MISS",
    },
  });
});

// ── GET /metrics/platform ─────────────────────────────────────────────────────
// Admin-only: requires both x-naelao-role: owner header AND a shared
// internal secret (x-naelao-platform-secret) to prevent external callers.
// No KV cache — admins always get fresh data.
app.get("/metrics/platform", requireInternalHmac((c) => (c.env as unknown as AnalyticsEnv).PLATFORM_SECRET), async (c) => {
  // Role check: must be platform owner
  const role = c.req.header("x-naelao-role") ?? "";
  if (role !== "owner") {
    return c.json(
      { error_code: "forbidden", message: "Platform metrics require owner role" },
      403
    );
  }

  const period = parsePeriod(new URL(c.req.url).searchParams.get("period"));

  const accountId = c.env.CF_ACCOUNT_ID;
  const apiToken = c.env.CF_ANALYTICS_API_TOKEN;

  if (!accountId || !apiToken) {
    return c.json(
      {
        error_code: "configuration_error",
        message: "CF_ACCOUNT_ID and CF_ANALYTICS_API_TOKEN must be configured",
      },
      503
    );
  }

  const metrics = await getPlatformMetrics(accountId, apiToken, period);

  return c.json(metrics);
});

app.get("/metrics/runtime-economics", requireInternalHmac((c) => (c.env as unknown as AnalyticsEnv).PLATFORM_SECRET), async (c) => {
  if ((c.req.header("x-naelao-role") ?? "") !== "owner") {
    return c.json({ error_code: "forbidden", message: "Runtime economics metrics require owner role" }, 403);
  }
  if (!c.env.CF_ACCOUNT_ID || !c.env.CF_ANALYTICS_API_TOKEN) {
    return c.json({
      error_code: "configuration_error",
      message: "CF_ACCOUNT_ID and CF_ANALYTICS_API_TOKEN must be configured",
    }, 503);
  }
  const period = parsePeriod(new URL(c.req.url).searchParams.get("period"));
  return c.json(await getRuntimeEconomicsMetrics(
    c.env.CF_ACCOUNT_ID,
    c.env.CF_ANALYTICS_API_TOKEN,
    period,
  ));
});

// ── Error handler ─────────────────────────────────────────────────────────────

app.onError((err, c) =>
  errorResponse(err, c.get("requestId") ?? "unknown")
);

// ── 404 catch-all ─────────────────────────────────────────────────────────────

app.notFound((c) =>
  c.json({ error_code: "not_found", message: "Route not found" }, 404)
);

// ── Queue consumer ────────────────────────────────────────────────────────────
// G-H04: Drains the naelao-analytics-events queue into CF Analytics Engine.
// Each message in the batch is an AnalyticsEvent written by other workers.
// Messages are ack'd individually after a successful write so that transient
// errors cause a retry (message stays in queue) rather than silent data loss.

export async function queue(
  batch: MessageBatch<AnalyticsEvent>,
  env: AnalyticsEnv
): Promise<void> {
  for (const message of batch.messages) await runWithTrace(entryTrace(message.body), async () => {
    try {
      const kind = writeEvent(env.ANALYTICS, message.body);
      if (kind === "malformed") {
        console.warn("[analytics/queue] invalid event — retrying to configured DLQ");
        message.retry();
        return;
      }
      if (kind === "unknown_event_type") {
        // Retrying cannot make an unknown type known: drop it and count it.
        console.warn("[analytics/queue] unknown event type dropped");
        message.ack();
        return;
      }
      message.ack();
    } catch (err) {
      console.error("[analytics/queue] failed to write event:", errorLabel(err));
      // Retry: do NOT ack — CF Queues will retry up to max_retries
      message.retry();
    }
  });
}

// ── Default export ────────────────────────────────────────────────────────────

export { NonceStoreDO } from "@naelao/http";

export default traceHandlers({
  fetch: app.fetch,
  queue: queue as ExportedHandlerQueueHandler<AnalyticsEnv>,
}) satisfies ExportedHandler<AnalyticsEnv>;
