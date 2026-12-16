import { describe, expect, it } from "vitest";
import { scrubPii } from "@naelao/logger";

// D24.M7 logger: scrubPii corpus. Each entry is a value that must never reach a log line unredacted.

const LEAK_CORPUS: Array<{ name: string; value: string; secret: string }> = [
  { name: "email", value: "contact jane.doe@example.com today", secret: "jane.doe@example.com" },
  { name: "card with spaces", value: "card 4111 1111 1111 1111 declined", secret: "4111 1111 1111 1111" },
  { name: "card with dashes", value: "card 4111-1111-1111-1111", secret: "4111-1111-1111-1111" },
  { name: "us ssn", value: "ssn 123-45-6789 on file", secret: "123-45-6789" },
  { name: "phone with country code", value: "call +1 (415) 555-0100 now", secret: "555-0100" },
  { name: "phone with dots", value: "call 415.555.0100", secret: "415.555.0100" },
  { name: "bearer token", value: "Authorization failed for Bearer abcDEF123456.tokenPart-xyz", secret: "abcDEF123456.tokenPart-xyz" },
  { name: "jwt", value: "session eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEifQ.c2lnbmF0dXJlMTIz end", secret: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEifQ.c2lnbmF0dXJlMTIz" },
];

const SENSITIVE_KEYS: Array<[string, string]> = [
  ["password", "hunter2-long"],
  ["x-api-key", "sk-live-abcdef"],
  ["Authorization", "Bearer abc"],
  ["set_cookie", "sid=abc"],
  ["client_secret", "cs_abc"],
  ["email", "jane@example.com"],
  ["phone_number", "+14155550100"],
  ["signingKey", "k-123"],
];

describe("logger scrubPii corpus (D24-05)", () => {
  for (const { name, value, secret } of LEAK_CORPUS) {
    it(`redacts ${name} inside a message string`, () => {
      const scrubbed = JSON.stringify(scrubPii({ message: value }));
      expect(scrubbed).not.toContain(secret);
      expect(scrubbed).toContain("[REDACTED]");
    });
  }

  for (const [key, value] of SENSITIVE_KEYS) {
    it(`redacts the value of field ${key} whatever its casing`, () => {
      expect(scrubPii({ nested: { [key]: value } })).toEqual({ nested: { [key]: "[REDACTED]" } });
    });
  }

  it("leaves ordinary operational values intact", () => {
    const safe = { message: "ran in 42 ms", count: 3, id: "run_abc123", status: "ok", order: "1234567890123" };
    expect(scrubPii(safe)).toEqual(safe);
  });
});
