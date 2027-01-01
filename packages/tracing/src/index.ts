// x-trace-id propagation across service bindings, span writing to Analytics Engine
// @ts-ignore -- only typed where @types/node is loaded; every Worker runs with nodejs_compat.
import { AsyncLocalStorage } from "node:async_hooks";

export interface Span {
  trace_id: string;
  span_id: string;
  parent_span_id?: string;
  service: string;
  operation: string;
  started_at: string;
  duration_ms?: number;
  status: "ok" | "error";
  attributes: Record<string, string | number | boolean>;
}

export interface TracingConfig {
  service: string;
  dataset: AnalyticsEngineDataset;
}

export interface ActionReceipt {
  tenant_id: string;
  space_id: string;
  action_id: string;
  idempotency_key: string;
  actor_id: string;
  run_id: string;
  task_id: string | null;
  worker_id: string;
  trace_id: string;
  span_id: string;
  action: string;
  input_hash: string;
  output_hash: string;
  grant_id: string | null;
  cost_micros: number;
  outcome: "pending" | "succeeded" | "failed" | "unknown";
  decision_summary: string;
  created_at: string;
  prev_hash: string;
  key_version: string;
  receipt_hash: string;
}

export type ActionReceiptDraft = Omit<
  ActionReceipt,
  "prev_hash" | "receipt_hash"
>;
const TRACE_ID_PATTERN = /^[0-9a-f]{32}$/i;
const MAX_ATTRIBUTE_COUNT = 64;
const MAX_ATTRIBUTE_KEY_CHARS = 128;
const MAX_ATTRIBUTE_VALUE_CHARS = 2_048;
const MAX_ATTRIBUTE_JSON_CHARS = 12_000;

const RECEIPT_FIELDS: readonly (keyof ActionReceiptDraft)[] = [
  "tenant_id",
  "space_id",
  "action_id",
  "idempotency_key",
  "actor_id",
  "run_id",
  "task_id",
  "worker_id",
  "trace_id",
  "span_id",
  "action",
  "input_hash",
  "output_hash",
  "grant_id",
  "cost_micros",
  "outcome",
  "decision_summary",
  "created_at",
  "key_version",
];

export function actionReceiptPayload(
  draft: ActionReceiptDraft,
  previousHash: string
): string {
  return JSON.stringify([
    previousHash,
    ...RECEIPT_FIELDS.map((field) => draft[field]),
  ]);
}

export async function signActionReceipt(
  draft: ActionReceiptDraft,
  previousHash: string,
  secret: string
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(actionReceiptPayload(draft, previousHash))
  );
  return [...new Uint8Array(signature)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function verifyActionReceiptChain(
  rows: readonly ActionReceipt[],
  secretsByVersion: Readonly<Record<string, string>>,
  genesisHash = "0".repeat(64)
): Promise<{ valid: boolean; entries: number; invalid_action_id?: string }> {
  let previous = genesisHash;
  for (const row of rows) {
    const secret = secretsByVersion[row.key_version];
    if (!secret || row.prev_hash !== previous)
      return {
        valid: false,
        entries: rows.length,
        invalid_action_id: row.action_id,
      };
    const { prev_hash: _prevHash, receipt_hash: _receiptHash, ...draft } = row;
    const expected = await signActionReceipt(draft, previous, secret);
    if (expected !== row.receipt_hash)
      return {
        valid: false,
        entries: rows.length,
        invalid_action_id: row.action_id,
      };
    previous = row.receipt_hash;
  }
  return { valid: true, entries: rows.length };
}

export interface TraceContext {
  traceId: string;
  parentSpanId: string;
  sampled: boolean;
}

export function parseTraceparent(
  value: string | null | undefined
): TraceContext | null {
  if (!value) return null;
  const match = /^(?:00)-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i.exec(
    value.trim()
  );
  const traceId = match?.[1];
  const parentSpanId = match?.[2];
  const flags = match?.[3];
  if (
    !traceId ||
    !parentSpanId ||
    !flags ||
    /^0+$/.test(traceId) ||
    /^0+$/.test(parentSpanId)
  )
    return null;
  return {
    traceId: traceId.toLowerCase(),
    parentSpanId: parentSpanId.toLowerCase(),
    sampled: (Number.parseInt(flags, 16) & 1) === 1,
  };
}

export function formatTraceparent(
  traceId: string,
  spanId: string,
  sampled = true
): string {
  if (
    !/^[0-9a-f]{32}$/i.test(traceId) ||
    /^0+$/.test(traceId) ||
    !/^[0-9a-f]{16}$/i.test(spanId) ||
    /^0+$/.test(spanId)
  ) {
    throw new Error("invalid_trace_context");
  }
  return `00-${traceId.toLowerCase()}-${spanId.toLowerCase()}-${sampled ? "01" : "00"}`;
}

export function generateTraceId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function generateSpanId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function extractTraceId(
  headers: Headers | Record<string, string | undefined>
): string {
  const get = (h: string) =>
    headers instanceof Headers
      ? (headers.get(h) ?? undefined)
      : (headers as Record<string, string | undefined>)[h];
  const candidate = get("x-trace-id") ?? get("x-request-id");
  return candidate &&
    TRACE_ID_PATTERN.test(candidate) &&
    !/^0+$/.test(candidate)
    ? candidate.toLowerCase()
    : generateTraceId();
}

export function injectTraceId(headers: Headers, traceId: string): void {
  if (!TRACE_ID_PATTERN.test(traceId) || /^0+$/.test(traceId))
    throw new Error("invalid_trace_context");
  headers.set("x-trace-id", traceId);
}

export class Tracer {
  constructor(
    private readonly config: TracingConfig,
    private readonly traceId: string
  ) {
    if (!TRACE_ID_PATTERN.test(traceId) || /^0+$/.test(traceId))
      throw new Error("invalid_trace_context");
    if (!config.service || config.service.length > 256)
      throw new Error("invalid_trace_service");
  }

  startSpan(operation: string, parentSpanId?: string): ActiveSpan {
    if (!operation || operation.length > 256)
      throw new Error("invalid_trace_operation");
    if (parentSpanId !== undefined && !/^[0-9a-f]{16}$/i.test(parentSpanId))
      throw new Error("invalid_trace_context");
    const span: Span = {
      trace_id: this.traceId,
      span_id: generateSpanId(),
      service: this.config.service,
      operation,
      started_at: new Date().toISOString(),
      status: "ok",
      attributes: {},
    };
    if (parentSpanId !== undefined) span.parent_span_id = parentSpanId;
    const startMs = Date.now();
    return new ActiveSpan(span, startMs, this.config.dataset);
  }
}

export class ActiveSpan {
  private ended = false;

  constructor(
    private readonly span: Span,
    private readonly startMs: number,
    private readonly dataset: AnalyticsEngineDataset
  ) {}

  setAttribute(key: string, value: string | number | boolean): this {
    if (
      !key ||
      key.length > MAX_ATTRIBUTE_KEY_CHARS ||
      ["__proto__", "prototype", "constructor"].includes(key)
    )
      throw new Error("invalid_trace_attribute_key");
    if (typeof value === "string" && value.length > MAX_ATTRIBUTE_VALUE_CHARS)
      throw new Error("trace_attribute_value_too_large");
    if (typeof value === "number" && !Number.isFinite(value))
      throw new Error("invalid_trace_attribute_value");
    if (
      !Object.hasOwn(this.span.attributes, key) &&
      Object.keys(this.span.attributes).length >= MAX_ATTRIBUTE_COUNT
    ) {
      throw new Error("too_many_trace_attributes");
    }
    const previous = this.span.attributes[key];
    this.span.attributes[key] = value;
    if (
      JSON.stringify(this.span.attributes).length > MAX_ATTRIBUTE_JSON_CHARS
    ) {
      if (previous === undefined) delete this.span.attributes[key];
      else this.span.attributes[key] = previous;
      throw new Error("trace_attributes_too_large");
    }
    return this;
  }

  setError(err: unknown): this {
    this.span.status = "error";
    const message = String(err).slice(0, MAX_ATTRIBUTE_VALUE_CHARS);
    try {
      this.setAttribute("error", message);
    } catch {
      // Keep the span status even if the bounded attribute budget is exhausted.
    }
    return this;
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    this.span.duration_ms = Math.max(0, Date.now() - this.startMs);
    this.writeToAE().catch(() => {
      /* best-effort */
    });
  }

  private async writeToAE(): Promise<void> {
    this.dataset.writeDataPoint({
      blobs: [
        this.span.trace_id,
        this.span.span_id,
        this.span.parent_span_id ?? "",
        this.span.service,
        this.span.operation,
        this.span.status,
        JSON.stringify(this.span.attributes),
      ],
      doubles: [this.span.duration_ms ?? 0],
      indexes: [this.span.trace_id],
    });
  }

  get spanId(): string {
    return this.span.span_id;
  }
}

export function createTracer(config: TracingConfig, traceId: string): Tracer {
  return new Tracer(config, traceId);
}

// ── Trace propagation helpers (D19.8.4) ───────────────────────────────────────

export interface TraceEnvelope {
  traceId: string;
  sampled?: boolean;
}

/**
 * The trace a request belongs to: the incoming W3C traceparent when valid, otherwise a fresh trace
 * id. Never throws, so an unparseable header cannot fail the request it arrived on.
 */
export function traceparentFor(request: Request | Headers): TraceEnvelope & { parentSpanId?: string } {
  const headers = request instanceof Headers ? request : request.headers;
  const incoming = parseTraceparent(headers.get("traceparent"));
  if (incoming) {
    return { traceId: incoming.traceId, sampled: incoming.sampled, parentSpanId: incoming.parentSpanId };
  }
  return { traceId: generateTraceId(), sampled: true };
}

/** Structural type of a service-binding Fetcher or a Durable Object stub. */
export interface TraceableFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

/**
 * Wraps an internal fetch target so every call carries the trace (D19.8.4). Each call gets its own
 * child span id under the same trace id, and the x-trace-id header is set for consumers that read
 * the legacy header. A traceparent the caller already set is left untouched.
 */
export function withTrace(target: TraceableFetcher, trace: TraceEnvelope): TraceableFetcher {
  const sampled = trace.sampled ?? true;
  return {
    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const request = new Request(input as RequestInfo, init);
      if (!request.headers.has("traceparent")) {
        request.headers.set("traceparent", formatTraceparent(trace.traceId, generateSpanId(), sampled));
        request.headers.set("x-trace-id", trace.traceId.toLowerCase());
      }
      return target.fetch(request);
    },
  };
}

// ── Per-request trace context (D19.8.4) ───────────────────────────────────────
// AsyncLocalStorage keeps one trace per request or run. A field on a Durable Object would be
// shared by overlapping runs. The store lives on globalThis so that a bundle holding both the
// package build and its source still has one context.

interface TraceStore {
  run<T>(trace: TraceEnvelope, fn: () => T): T;
  getStore(): TraceEnvelope | undefined;
}

const STORE_KEY = Symbol.for("naelao.trace-context");
const holder = globalThis as unknown as Record<symbol, TraceStore | undefined>;
const store: TraceStore = (holder[STORE_KEY] ??= new (AsyncLocalStorage as unknown as new () => TraceStore)());

export function runWithTrace<T>(trace: TraceEnvelope, fn: () => T): T {
  return store.run({ traceId: trace.traceId.toLowerCase(), sampled: trace.sampled ?? true }, fn);
}

/** The trace of the current request or run, or undefined outside one. */
export function currentTrace(): TraceEnvelope | undefined {
  return store.getStore();
}

/** The current trace id; outside any request or run, a fresh one. */
export function currentTraceId(): string {
  return store.getStore()?.traceId ?? generateTraceId();
}

/**
 * Wraps an internal target (service binding or Durable Object stub) so the call carries the current
 * trace. Never use it on a third-party fetch. The arguments keep their shape.
 */
export function traced<T extends { fetch: (...args: never[]) => unknown }>(target: T): Pick<T, "fetch"> {
  const fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const inner = target as unknown as TraceableFetcher;
    const isRequest = typeof input === "object" && "headers" in input;
    const given = init?.headers ?? (isRequest ? (input as Request).headers : undefined);
    if (new Headers(given).has("traceparent")) return init === undefined ? inner.fetch(input) : inner.fetch(input, init);
    const trace = store.getStore() ?? { traceId: generateTraceId(), sampled: true };
    const added = {
      traceparent: formatTraceparent(trace.traceId, generateSpanId(), trace.sampled ?? true),
      "x-trace-id": trace.traceId,
    };
    // A plain header object stays a plain object; anything else becomes Headers.
    let headers: HeadersInit;
    if (!(given instanceof Headers) && !Array.isArray(given)) {
      headers = { ...(given as Record<string, string> | undefined), ...added };
    } else {
      const merged = new Headers(given as Headers);
      for (const [name, value] of Object.entries(added)) merged.set(name, value);
      headers = merged;
    }
    if (isRequest) return inner.fetch(new Request(input as Request, { ...init, headers }));
    return inner.fetch(input, { ...init, headers });
  };
  return { fetch } as unknown as Pick<T, "fetch">;
}

/**
 * The trace an entry point runs under: the incoming traceparent (a request), a trace_id carried by a
 * queue message or workflow payload, the trace already in progress, or a fresh one.
 */
export function entryTrace(input: unknown): TraceEnvelope {
  const value = input as { headers?: unknown; trace_id?: unknown; payload?: { trace_id?: unknown } } | null | undefined;
  if (value?.headers instanceof Headers) {
    const incoming = parseTraceparent(value.headers.get("traceparent"));
    if (incoming) return { traceId: incoming.traceId, sampled: incoming.sampled };
  }
  const carried = value?.payload?.trace_id ?? value?.trace_id;
  if (typeof carried === "string" && TRACE_ID_PATTERN.test(carried) && !/^0+$/.test(carried))
    return { traceId: carried.toLowerCase(), sampled: true };
  return store.getStore() ?? { traceId: generateTraceId(), sampled: true };
}

const HANDLER_NAMES = ["fetch", "scheduled", "queue", "email", "alarm", "run", "webSocketMessage", "webSocketClose", "webSocketError"];

type AnyHandler = (this: unknown, ...args: unknown[]) => unknown;

/** One line per request: method, outcome and time, never the address, which can carry what a person wrote.
 *  Cloudflare's own per-request log is off for the same reason (`invocation_logs` in every wrangler.toml). */
function logged(request: unknown, trace_id: string, result: unknown): unknown {
  const startedAt = Date.now();
  const method = (request as { method?: unknown } | null)?.method;
  const line = (status: number) => console.log(JSON.stringify({ event: "request", trace_id, method, status, duration_ms: Date.now() - startedAt }));
  if (!(result instanceof Promise)) { line((result as Response | undefined)?.status ?? 0); return result; }
  return result.then((response: Response | undefined) => { line(response?.status ?? 0); return response; },
    (error: unknown) => { line(500); throw error; });
}

function wrapHandlers(target: Record<string, unknown>): void {
  for (const name of HANDLER_NAMES) {
    if (!Object.hasOwn(target, name) || typeof target[name] !== "function") continue;
    const original = target[name] as AnyHandler;
    target[name] = function (this: unknown, ...args: unknown[]) {
      // webSocket callbacks receive the socket, not a request.
      const trace = entryTrace(name.startsWith("webSocket") ? undefined : args[0]);
      return runWithTrace(trace, () => {
        const result = original.apply(this, args);
        return name === "fetch" ? logged(args[0], trace.traceId, result) : result;
      });
    };
  }
}

/** Entry point for a module Worker: `export default traceHandlers({ fetch, scheduled })`. */
export function traceHandlers<T extends object>(handlers: T): T {
  const copy = { ...handlers };
  wrapHandlers(copy as Record<string, unknown>);
  return copy;
}

/** Entry point for Durable Object, Workflow and entrypoint classes: call once after the class. */
export function traceClass(target: { prototype: object }): void {
  wrapHandlers(target.prototype as Record<string, unknown>);
}

interface SendableQueue {
  send: (body: never, options?: never) => unknown;
}

/** A queue message carries the trace of the request or run that sent it, as `trace_id`. */
export function withTraceId<T>(body: T): T {
  const trace = store.getStore();
  if (!trace || !body || typeof body !== "object" || Array.isArray(body) || "trace_id" in body) return body;
  return { ...body, trace_id: trace.traceId };
}

export function tracedQueue<T extends SendableQueue>(queue: T): T {
  type Loose = { send(...args: unknown[]): Promise<void>; sendBatch(messages: Iterable<{ body: unknown }>, options?: unknown): Promise<void> };
  const inner = queue as unknown as Loose;
  return {
    send: (body: unknown, ...rest: unknown[]) => inner.send(withTraceId(body), ...rest),
    sendBatch: (messages: Iterable<{ body: unknown }>, ...rest: [unknown?]) =>
      inner.sendBatch(Array.from(messages, (message) => ({ ...message, body: withTraceId(message.body) })), ...rest),
  } as unknown as T;
}
