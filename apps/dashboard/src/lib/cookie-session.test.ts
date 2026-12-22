import { afterEach, describe, expect, it, vi } from "vitest";
import { DELETE, POST } from "../app/api/session/route";
import { GET, POST as PROXY_POST } from "../app/api/naelao/[...naelaoRoute]/route";
import { adoptCookieSession, isCookieSession } from "./cookie-session";

const claims = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url");
const token = `aGVhZA.${claims}.c2ln`;
const request = (path: string, method: string, headers: Record<string, string> = {}, body?: unknown) => new Request(`https://console.test${path}`, {
  method, headers: { "x-naelao-cookie-session": "1", origin: "https://console.test", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}),
});
const cookie = { cookie: `__Host-naelao-team=${token}` };
const context = (path: string) => ({ params: { naelaoRoute: path.split("/") } });

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("console cookie session (D01.W6)", () => {
  it("sets an HttpOnly, Strict cookie and refuses other origins and non-tokens", async () => {
    const set = await POST(request("/api/session", "POST", {}, { token }));
    expect(set.headers.get("set-cookie")).toMatch(new RegExp(`^__Host-naelao-team=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Expires=`));
    expect((await POST(request("/api/session", "POST", { origin: "https://evil.test" }, { token }))).status).toBe(403);
    expect((await POST(request("/api/session", "POST", {}, { token: "a; Domain=x" }))).status).toBe(400);
  });

  it("adds the bearer token to proxied calls and never forwards the cookie", async () => {
    const upstream = vi.fn(async (_url: URL, _init: RequestInit) => new Response("{}"));
    vi.stubGlobal("fetch", upstream);
    expect((await GET(request("/api/naelao/v1/spaces", "GET", cookie), context("v1/spaces"))).status).toBe(200);
    const sent = upstream.mock.calls[0]![1].headers as Headers;
    expect(sent.get("authorization")).toBe(`Bearer ${token}`);
    expect(sent.get("cookie")).toBeNull();
    expect((await PROXY_POST(request("/api/naelao/v1/spaces", "POST", { ...cookie, "x-naelao-cookie-session": "" }), context("v1/spaces"))).status).toBe(403);
    expect((await GET(request("/api/naelao/v1/spaces", "GET"), context("v1/spaces"))).status).toBe(401);
    expect((await GET(request("/api/naelao/v1/internal/x", "GET", cookie), context("v1/internal/x"))).status).toBe(404);
  });

  it("revokes before clearing, and keeps the cookie when revoking fails", async () => {
    const upstream = vi.fn(async () => new Response(null, { status: 500 }));
    vi.stubGlobal("fetch", upstream);
    expect((await DELETE(request("/api/session", "DELETE", cookie))).status).toBe(502);
    upstream.mockResolvedValue(new Response("{}"));
    expect((await DELETE(request("/api/session", "DELETE", cookie))).headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("keeps only the unsigned claims in the page when the flag is on", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
    expect(await adoptCookieSession(token)).toBe(token);
    vi.stubEnv("NEXT_PUBLIC_COOKIE_SESSIONS", "true");
    const held = await adoptCookieSession(token);
    expect(held).toBe(`aGVhZA.${claims}.`);
    expect(isCookieSession(held)).toBe(true);
  });
});

describe("forwarded query", () => {
  it("keeps the caller's own path parameter and drops the route parameter the host adds", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: URL) => { calls.push(String(input)); return Response.json({}); }));
    await GET(request("/api/naelao/v1/x?path=a%2Fb.txt&naelaoRoute=v1&naelaoRoute=x", "GET", cookie), context("v1/x"));
    expect(new URL(calls[0]!).search).toBe("?path=a%2Fb.txt");
  });
});
