import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@naelao/client-sdk";

// D24.M1.1 request core: encoded path segments, timeout, retry policy, typed errors.

type Captured = { method: string; url: string; headers: Record<string, string> };

function headersOf(init?: RequestInit): Record<string, string> {
  const out: Record<string, string> = {};
  new Headers(init?.headers as HeadersInit | undefined).forEach((value, key) => { out[key.toLowerCase()] = value; });
  return out;
}

function stubFetch(responder: (call: number, captured: Captured) => Response | Promise<Response>) {
  const calls: Captured[] = [];
  const mock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const captured: Captured = { method: init?.method ?? "GET", url: String(input), headers: headersOf(init) };
    calls.push(captured);
    return responder(calls.length, captured);
  });
  vi.stubGlobal("fetch", mock);
  return { mock, calls };
}

describe("client SDK request core (D24-01)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("encodes every interpolated path segment so an id cannot change the route", async () => {
    const { calls } = stubFetch(() => Response.json({ data: {} }));
    const client = createClient({ baseUrl: "https://api.example.test", jwt: "t" });

    await client.spaces.get("a/../b");
    await client.sessions.list("a/../b");
    await client.messages.send("a/../b", "s?x", "hi");
    await client.apiKeys.revoke("../api-keys");

    expect(calls.map((c) => new URL(c.url).pathname)).toEqual([
      "/v1/spaces/a%2F..%2Fb",
      "/v1/spaces/a%2F..%2Fb/sessions",
      "/v1/spaces/a%2F..%2Fb/sessions/s%3Fx/messages",
      "/v1/builder/api-keys/..%2Fapi-keys",
    ]);
  });

  it("aborts a request that exceeds the configured timeout with a typed error", async () => {
    vi.stubGlobal("fetch", vi.fn((_input: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      // Like fetch, the request rejects when the signal passed in init aborts.
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    })));
    const client = createClient({ baseUrl: "https://api.example.test", jwt: "t", timeoutMs: 20, retryBaseDelayMs: 1 });

    const result = await client.spaces.list();

    expect(result).toMatchObject({ status: 408, error: { error_code: "request_timeout" } });
  });

  it("defaults the request timeout to 30 seconds", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    vi.stubGlobal("fetch", vi.fn((_input: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      if (init?.signal) signals.push(init.signal);
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    })));
    const client = createClient({ baseUrl: "https://api.example.test", jwt: "t" });

    const pending = client.spaces.list();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(signals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signals[0]?.aborted).toBe(true);
    void pending.catch(() => undefined);
  });

  it("does not retry a POST without an idempotency key, even on 503", async () => {
    const { mock } = stubFetch(() => Response.json({ error_code: "unavailable", message: "busy" }, { status: 503 }));
    const client = createClient({ baseUrl: "https://api.example.test", jwt: "t", retryBaseDelayMs: 1 });

    const result = await client.sessions.create("space-1");

    expect(mock).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ status: 503, error: { error_code: "unavailable" } });
  });

  it("retries a POST with an idempotency key at most 3 times, reusing the same key", async () => {
    const { mock, calls } = stubFetch(() => Response.json({ error_code: "unavailable", message: "busy" }, { status: 503 }));
    const client = createClient({ baseUrl: "https://api.example.test", jwt: "t", retryBaseDelayMs: 1 });

    const result = await client.sessions.create("space-1", {}, { idempotencyKey: "key-1" });

    expect(mock).toHaveBeenCalledTimes(4);
    expect(calls.every((c) => c.headers["idempotency-key"] === "key-1")).toBe(true);
    expect(result).toMatchObject({ status: 503 });
  });

  it("retries an idempotent GET on 503 and returns the later success", async () => {
    const { mock } = stubFetch((call) => call === 1
      ? Response.json({ error_code: "unavailable", message: "busy" }, { status: 503 })
      : Response.json({ data: [{ id: "space-1", name: "A", status: "active", space_type_id: "t", created_at: "now" }] }));
    const client = createClient({ baseUrl: "https://api.example.test", jwt: "t", retryBaseDelayMs: 1 });

    const result = await client.spaces.list();

    expect(mock).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ data: [{ id: "space-1" }] });
  });

  it("honours 429 Retry-After for an idempotent request", async () => {
    const { mock } = stubFetch((call) => call === 1
      ? new Response(JSON.stringify({ error_code: "rate_limited", message: "slow down" }), { status: 429, headers: { "Retry-After": "0" } })
      : Response.json({ data: { id: "space-1" } }));
    const client = createClient({ baseUrl: "https://api.example.test", jwt: "t", retryBaseDelayMs: 1 });

    const result = await client.spaces.get("space-1");

    expect(mock).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ data: { id: "space-1" } });
  });

  it("returns typed errors that carry error_code, message and request_id", async () => {
    stubFetch(() => new Response(JSON.stringify({ error_code: "forbidden", message: "no" }), {
      status: 403,
      headers: { "x-request-id": "req-123" },
    }));
    const client = createClient({ baseUrl: "https://api.example.test", jwt: "t" });

    const result = await client.spaces.get("space-1");

    expect(result).toMatchObject({ status: 403, error: { error_code: "forbidden", message: "no", request_id: "req-123" } });
  });

  it("refreshes an expired JWT once on 401 and retries the request", async () => {
    const { mock, calls } = stubFetch((call) => call === 1
      ? Response.json({ error_code: "expired", message: "expired" }, { status: 401 })
      : Response.json({ data: { id: "space-1" } }));
    const onTokenExpired = vi.fn(async () => "fresh-token");
    const client = createClient({ baseUrl: "https://api.example.test", jwt: "old-token", onTokenExpired });

    const result = await client.spaces.get("space-1");

    expect(onTokenExpired).toHaveBeenCalledTimes(1);
    expect(mock).toHaveBeenCalledTimes(2);
    expect(calls[1]?.headers.authorization).toBe("Bearer fresh-token");
    expect(result).toMatchObject({ data: { id: "space-1" } });
  });

  it("never sends a stack trace or raw body on a 5xx response", async () => {
    stubFetch(() => new Response("Error: boom\n    at handler (worker.js:1:1)", { status: 500 }));
    const client = createClient({ baseUrl: "https://api.example.test", jwt: "t", retryBaseDelayMs: 1 });

    const result = await client.spaces.list();

    expect(result).toMatchObject({ status: 500, error: { error_code: "unknown" } });
    expect(JSON.stringify(result)).not.toContain("worker.js");
  });
});
