import { describe, expect, it } from "vitest";
import { platformsNeedingReauth, setReauth, signInRefused } from "./reauth.js";

describe("reconnect mark (D11.M4.2)", () => {
  const store = () => { const map = new Map<string, string>(); return { map, get: async (k: string) => map.get(k) ?? null, put: async (k: string, v: string) => { map.set(k, v); }, delete: async (k: string) => { map.delete(k); } }; };

  it("marks only a refused sign-in, not an outage", () => {
    expect(signInRefused(new Error("OAuth token refresh failed: 400 invalid_grant"))).toBe(true);
    expect(signInRefused(new Error("OAuth token refresh failed: 401"))).toBe(true);
    expect(signInRefused(new Error("OAuth token refresh failed: 500"))).toBe(false);
    expect(signInRefused(new Error("OAuth token refresh failed: 429"))).toBe(false);
    expect(signInRefused(new Error("network"))).toBe(false);
  });

  it("is read back per tenant and Space, and cleared by a new sign-in", async () => {
    const kv = store();
    await setReauth(kv, "t1", "s1", "google", true);
    expect([...await platformsNeedingReauth(kv, "t1", "s1", ["google", "whop"])]).toEqual(["google"]);
    expect((await platformsNeedingReauth(kv, "t2", "s1", ["google"])).size).toBe(0);
    expect((await platformsNeedingReauth(kv, "t1", "s2", ["google"])).size).toBe(0);
    await setReauth(kv, "t1", "s1", "google", false);
    expect(kv.map.size).toBe(0);
  });
});
