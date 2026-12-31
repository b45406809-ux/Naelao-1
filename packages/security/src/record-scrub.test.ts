import { describe, expect, it } from "vitest";
import { scrubSecrets, secretValuesOf } from "./record-scrub.js";

// Built from pieces so that secret scanners do not mistake them for real keys. All made up.
const made = (...parts: string[]) => parts.join("");

describe("scrubSecrets", () => {
  it.each([
    ["model key", made("sk-or-", "v1-", "a".repeat(40))],
    ["payment key", made("sk_", "live_", "A1".repeat(12))],
    ["Telegram bot", made("123456789", ":", "Ab3_".repeat(8), "xyz")],
    ["private key", made("-----BEGIN PRIVATE ", "KEY-----\nTUFERVVQ\n-----END PRIVATE KEY-----")],
    ["cut-off private key", made("-----BEGIN RSA PRIVATE ", "KEY-----\nTUFERVVQ")],
    ["card", "4111 1111 1111 1111"],
  ])("removes a %s", (_name, secret) => {
    expect(scrubSecrets(`before ${secret} after`)).not.toContain(secret.slice(-12));
  });

  it.each([
    ['{"password":"madeup-pass-1"}', "madeup-pass-1"],
    ['{\\"client_secret\\":\\"madeup-pass-2\\"}', "madeup-pass-2"],
    ["export API_TOKEN='madeup-pass-3'", "madeup-pass-3"],
    ["Set-Cookie: sid=madeup-pass-4; Path=/", "madeup-pass-4"],
    ["git clone https://bot:madeup-pass-5@example.test/r.git", "madeup-pass-5"],
    ["curl -u admin:madeup-pass-6 https://example.test", "madeup-pass-6"],
    ["tool --password madeup-pass-7", "madeup-pass-7"],
    ["Your verification code is 482913", "482913"],
  ])("removes the value in %s", (text, secret) => {
    expect(scrubSecrets(text)).not.toContain(secret);
  });

  it("removes by field name, however nested", () => {
    expect(scrubSecrets({ a: [{ apiKey: "x1", "X-Api-Key": "x2", otp: 123456, refresh_token: "x3" }] }))
      .toEqual({ a: [{ apiKey: "[secret removed]", "X-Api-Key": "[secret removed]", otp: "[secret removed]", refresh_token: "[secret removed]" }] });
  });

  it("removes known setting values", () => {
    const known = secretValuesOf({ PLATFORM_SECRET: "madeup-platform-value", BASE_URL: "https://example.test", DB: {} });
    expect(known).toEqual(["madeup-platform-value"]);
    expect(scrubSecrets("x madeup-platform-value y", known)).toBe("x [secret removed] y");
  });

  it("leaves ordinary records alone", () => {
    const ordinary = {
      tokens: 1200, input_tokens: 900, max_tokens: "4096", code: "const token = getToken();", key: "customer-42",
      text: "Token usage: 1200. The password reset page is at https://example.test/reset?page=2&q=secret+santa",
      ts: "1798761600000", id: "550e8400-e29b-41d4-a716-446655440000", oid: "9252dde1c3b0f4a8d7e6c5b4a3f2e1d0c9b8a7f6",
      command: "git log -u && ls --token-file ./x", nextPageToken: "CiAKGjBpNDd2Nmp2Zml2cXRwYjBpOXA",
      email: "someone@example.test", at: "2026-12-31T21:54:36Z",
    };
    expect(scrubSecrets(ordinary)).toEqual(ordinary);
  });

  it("does not change its input, and stays quick on large text", () => {
    const input = { password: "madeup-pass-8" };
    scrubSecrets(input);
    expect(input.password).toBe("madeup-pass-8");
    const started = Date.now();
    for (const text of ["a".repeat(200_000), "token".repeat(40_000), "1 ".repeat(100_000), "http://".repeat(20_000)]) scrubSecrets(text);
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});
