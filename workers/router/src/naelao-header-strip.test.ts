import { describe, expect, it } from "vitest";
import { stripNaelaoRequestHeaders } from "./naelao-header-strip.js";

const INTERNAL = [
  "x-naelao-tenant-id", "x-naelao-user-id", "x-naelao-role", "x-naelao-scopes", "x-naelao-internal-token",
  "x-naelao-end-user-id", "x-naelao-preferred-language", "x-naelao-space-id", "x-naelao-approval-id",
  "x-naelao-platform-secret", "x-naelao-timestamp", "x-naelao-nonce", "x-naelao-tenant", "x-naelao-admin",
  "x-naelao-debug", "x-naelao-role-override", "x-naelao-project-id", "x-naelao-session-id", "x-naelao-agent-id",
  "x-naelao-run-id", "x-naelao-worker", "x-naelao-internal", "x-naelao-signature", "x-naelao-key-id",
  "x-naelao-batch", "x-naelao-trace", "x-naelao-flag", "x-naelao-feature", "x-naelao-bypass", "x-naelao-z",
];

describe("D14-02 router strips every x-naelao-* request header", () => {
  it("removes all 30 internal header names from the outbound copy", () => {
    expect(INTERNAL).toHaveLength(30);
    const headers = new Headers();
    for (const name of INTERNAL) headers.set(name, "attacker-controlled");
    headers.set("authorization", "Bearer kept");
    headers.set("content-type", "application/json");
    const out = stripNaelaoRequestHeaders(headers);
    for (const name of INTERNAL) expect(out.has(name), name).toBe(false);
    expect(out.get("authorization")).toBe("Bearer kept");
    expect(out.get("content-type")).toBe("application/json");
  });

  it("is case-insensitive on the prefix", () => {
    const headers = new Headers({ "X-Naelao-Role": "owner" });
    expect(stripNaelaoRequestHeaders(headers).has("x-naelao-role")).toBe(false);
  });
});
