import { afterEach, describe, expect, it, vi } from "vitest";
import { DELETE, POST } from "../app/api/session/route";
import { adoptCookieSession } from "./productAccount";

// D01.W6: with cookie sessions on, the token moves into an HttpOnly cookie on the shell's origin.
const session = { end_user_id: "user-1", session_token: "nps_abc123", expires_at: new Date(Date.now() + 86_400_000).toISOString() };
const request = (method: string, body?: unknown, headers: Record<string, string> = {}) => new Request("https://shell.test/api/session", {
  method, headers: { origin: "https://shell.test", "x-naelao-cookie-session": "1", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}),
});

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("cookie sessions (D01.W6)", () => {
  it("sets an HttpOnly, Secure, Lax cookie that the router's reader understands", async () => {
    const response = await POST(request("POST", { space_id: "space-1", ...session }));
    expect(response.status).toBe(204);
    const cookie = response.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^__Host-naelao-desk=[A-Za-z0-9+/=]+; Path=\/; HttpOnly; Secure; SameSite=Lax; Expires=/);
    const value = JSON.parse(atob(cookie.split(";")[0]!.split("=").slice(1).join("=")));
    expect(value).toEqual({ token: "nps_abc123", userId: "user-1", productId: "space-1", spaceId: "space-1", expiresAt: session.expires_at });
  });

  it("refuses another origin, a missing header and a value that is not a session token", async () => {
    expect((await POST(request("POST", { space_id: "space-1", ...session }, { origin: "https://evil.test" }))).status).toBe(403);
    expect((await POST(request("POST", { space_id: "space-1", ...session }, { "x-naelao-cookie-session": "" }))).status).toBe(403);
    expect((await POST(request("POST", { space_id: "space-1", ...session, session_token: "not-a-token" }))).status).toBe(400);
  });

  it("revokes at the API before clearing the cookie, and keeps it when revoking fails", async () => {
    const set = await POST(request("POST", { space_id: "space-1", ...session }));
    const cookie = set.headers.get("set-cookie")!.split(";")[0]!;
    const upstream = vi.fn(async () => new Response(null, { status: 500 }));
    vi.stubGlobal("fetch", upstream);
    const failed = await DELETE(request("DELETE", undefined, { cookie }));
    expect(failed.status).toBe(502);
    expect(failed.headers.get("set-cookie")).toBeNull();
    upstream.mockResolvedValue(new Response("{}", { status: 200 }));
    const done = await DELETE(request("DELETE", undefined, { cookie }));
    expect(done.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(JSON.parse((upstream.mock.calls[1] as unknown as [string, { body: string }])[1].body)).toEqual({ end_user_id: "user-1", session_token: "nps_abc123" });
  });

  it("swaps the token for the cookie marker only when the flag is on, and fails closed", async () => {
    const send = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", send);
    expect((await adoptCookieSession("space-1", session)).session_token).toBe("nps_abc123");
    expect(send).not.toHaveBeenCalled();
    vi.stubEnv("NEXT_PUBLIC_COOKIE_SESSIONS", "true");
    expect((await adoptCookieSession("space-1", session)).session_token).toBe("cookie");
    send.mockResolvedValue(new Response(null, { status: 403 }));
    await expect(adoptCookieSession("space-1", session)).rejects.toThrow("secure session");
  });
});
