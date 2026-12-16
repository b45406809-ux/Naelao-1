import { describe, expect, it } from "vitest";
import { credentialHostAllowed, normalizeAllowedHosts, parseAllowedHostsJson } from "./credential-host-binding.js";

// Spec D11.M7.1 and D11.8.3: a bearer secret may only leave for hosts its owner listed.
describe("per-credential allowed hosts", () => {
  it("normalises exact lowercase DNS names and rejects wildcards, IPs, paths and ports", () => {
    expect(normalizeAllowedHosts(["API.Stripe.com", "hooks.example.test"])).toEqual({ ok: true, hosts: ["api.stripe.com", "hooks.example.test"] });
    for (const bad of ["*.stripe.com", "https://api.stripe.com", "api.stripe.com/v1", "api.stripe.com:443", "127.0.0.1", "[::1]", "localhost", ""]) {
      expect(normalizeAllowedHosts([bad]).ok, bad).toBe(false);
    }
    expect(normalizeAllowedHosts("api.stripe.com").ok).toBe(false);
    expect(normalizeAllowedHosts(Array.from({ length: 21 }, (_, i) => `h${i}.example.test`)).ok).toBe(false);
  });

  it("allows only the exact listed host, never a suffix or lookalike", () => {
    const allowed = ["api.stripe.com"];
    expect(credentialHostAllowed(allowed, new URL("https://api.stripe.com/v1/charges"))).toBe(true);
    expect(credentialHostAllowed(allowed, new URL("https://API.STRIPE.COM/v1"))).toBe(true);
    expect(credentialHostAllowed(allowed, new URL("https://evil.example/collect"))).toBe(false);
    expect(credentialHostAllowed(allowed, new URL("https://api.stripe.com.evil.example/"))).toBe(false);
    expect(credentialHostAllowed(allowed, new URL("https://evil.api.stripe.com/"))).toBe(false);
    expect(credentialHostAllowed(allowed, new URL("https://user@evil.example/?x=api.stripe.com"))).toBe(false);
  });

  it("denies every host when the list is empty", () => {
    expect(credentialHostAllowed([], new URL("https://api.stripe.com/"))).toBe(false);
  });

  it("treats a legacy row with no list as unrestricted, so existing connectors keep working", () => {
    expect(parseAllowedHostsJson(null)).toBeNull();
    expect(parseAllowedHostsJson(undefined)).toBeNull();
    expect(credentialHostAllowed(parseAllowedHostsJson(null), new URL("https://anywhere.example/"))).toBe(true);
  });

  it("fails closed on a corrupt stored list", () => {
    expect(parseAllowedHostsJson("{not json")).toEqual([]);
    expect(parseAllowedHostsJson('["*.example.test"]')).toEqual([]);
    expect(credentialHostAllowed(parseAllowedHostsJson("{not json"), new URL("https://api.stripe.com/"))).toBe(false);
  });
});
