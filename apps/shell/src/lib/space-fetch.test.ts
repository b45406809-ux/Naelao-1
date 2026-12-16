// D02.W6 / D-045: a Space-keyed fetch helper. Requests are keyed by Space; switching the active
// Space aborts the previous Space's in-flight requests and discards late responses for it.
import { describe, expect, it } from "vitest";
import { createSpaceFetcher, sessionRequestInit } from "./space-fetch";

type Pending = { url: string; signal: AbortSignal | undefined; resolve: (body: unknown) => void };

// `honorAbort: false` models a server that ignores the abort and still answers late.
function controllableFetch({ honorAbort = true }: { honorAbort?: boolean } = {}) {
  const calls: Pending[] = [];
  const fetchImpl = (url: string, init?: { signal?: AbortSignal }) =>
    new Promise<Response>((resolve, reject) => {
      if (honorAbort) {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      }
      calls.push({
        url,
        signal: init?.signal,
        resolve: (body) => resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })),
      });
    });
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("createSpaceFetcher (D02.W6)", () => {
  it("(a) aborts the previous Space's request when the active Space changes", async () => {
    const { calls, fetchImpl } = controllableFetch();
    const fetcher = createSpaceFetcher({ fetch: fetchImpl });
    fetcher.activate("space-a");
    const pendingA = fetcher.request("space-a", "/api/a/projects");
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.signal?.aborted).toBe(false);

    fetcher.activate("space-b");

    expect(calls[0]!.signal?.aborted).toBe(true);
    const result = await pendingA;
    expect(result.kind).toBe("aborted");
  });

  it("(b) discards a late response for a Space that is no longer active", async () => {
    const { calls, fetchImpl } = controllableFetch({ honorAbort: false });
    const fetcher = createSpaceFetcher({ fetch: fetchImpl });
    fetcher.activate("space-a");
    const pendingA = fetcher.request<{ name: string }>("space-a", "/api/a/projects");
    await flush();

    // The space changes while A's response is still in flight, and then A's response arrives.
    fetcher.activate("space-b");
    calls[0]!.resolve({ name: "stale A data" });
    const result = await pendingA;

    expect(result.kind).toBe("stale");
    expect(JSON.stringify(result)).not.toContain("stale A data");
  });

  it("returns the data for the active Space", async () => {
    const { calls, fetchImpl } = controllableFetch();
    const fetcher = createSpaceFetcher({ fetch: fetchImpl });
    fetcher.activate("space-b");
    const pendingB = fetcher.request<{ name: string }>("space-b", "/api/b/projects");
    await flush();
    calls[0]!.resolve({ name: "B data" });
    const result = await pendingB;

    expect(result).toEqual({ kind: "ok", spaceId: "space-b", data: { name: "B data" } });
  });

  it("(c) does not abort concurrent requests for the same Space", async () => {
    const { calls, fetchImpl } = controllableFetch();
    const fetcher = createSpaceFetcher({ fetch: fetchImpl });
    fetcher.activate("space-a");
    const first = fetcher.request("space-a", "/api/a/projects");
    const second = fetcher.request("space-a", "/api/a/sidebar");
    await flush();
    expect(calls).toHaveLength(2);

    // Re-activating the same Space is not a switch.
    fetcher.activate("space-a");

    expect(calls[0]!.signal?.aborted).toBe(false);
    expect(calls[1]!.signal?.aborted).toBe(false);
    calls[0]!.resolve({ ok: 1 });
    calls[1]!.resolve({ ok: 2 });
    expect((await first).kind).toBe("ok");
    expect((await second).kind).toBe("ok");
  });

  it("aborts when the caller's own signal fires", async () => {
    const { calls, fetchImpl } = controllableFetch();
    const fetcher = createSpaceFetcher({ fetch: fetchImpl });
    fetcher.activate("space-a");
    const owner = new AbortController();
    const pending = fetcher.request("space-a", "/api/a/projects", owner.signal);
    await flush();
    owner.abort();
    expect(calls[0]!.signal?.aborted).toBe(true);
    expect((await pending).kind).toBe("aborted");
  });
});

describe("sessionRequestInit and request init (D02.W6 layout effects)", () => {
  it("sends the session as the bearer token and end-user header, and keeps a POST body", async () => {
    const seen: Array<{ init: RequestInit | undefined }> = [];
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      seen.push({ init: init ?? undefined });
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const fetcher = createSpaceFetcher({ fetch: fetchImpl });
    await fetcher.request("s1", "/v1/spaces/s1/space-bot", undefined,
      sessionRequestInit({ sessionToken: "tok", endUserId: "u1" }, { method: "POST", body: "{}" }));
    const headers = new Headers(seen[0]!.init!.headers);
    expect(headers.get("authorization")).toBe("Bearer tok");
    expect(headers.get("x-naelao-end-user-id")).toBe("u1");
    expect(seen[0]!.init!.method).toBe("POST");
    expect(seen[0]!.init!.body).toBe("{}");
  });

  it("uses the cookie transport without a bearer header", () => {
    const init = sessionRequestInit({ sessionToken: "cookie", endUserId: "u1" });
    expect(new Headers(init.headers).get("authorization")).toBeNull();
    expect(init.credentials).toBe("include");
  });
});
