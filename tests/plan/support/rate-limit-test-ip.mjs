import { createHash } from "node:crypto";

const FALLBACK_TEST_IP = "127.0.0.1";
const TEST_CLIENT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Stable per-browser-test address from the RFC 2544 benchmark block; local harness only. */
export function rateLimitTestIp(value) {
  if (typeof value !== "string" || value.length > 36 || !TEST_CLIENT_UUID.test(value))
    return FALLBACK_TEST_IP;
  const hash = createHash("sha256").update(value).digest();
  return `198.${18 + (hash[0] & 1)}.${hash[1]}.${hash[2]}`;
}
