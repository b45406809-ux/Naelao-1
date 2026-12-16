// D18.M2.4 (T0-9, T0-10): one-click unsubscribe headers are present on notification mail, and a token can only
// unsubscribe the exact user and kind it was minted for.
import { describe, expect, it } from "vitest";
import { buildCloudflareEmail } from "./email-provider.js";
import { signUnsubscribeToken, unsubscribeHeaders, verifyUnsubscribeToken } from "./unsubscribe.js";

const SECRET = "synthetic-unsubscribe-secret";
const SCOPE = { tenantId: "tenant-a", userId: "user-a", kind: "run_failed" };

describe("D18.M2.4 unsubscribe", () => {
  it("T0-9: the mail payload carries List-Unsubscribe and List-Unsubscribe-Post", () => {
    const headers = unsubscribeHeaders("https://naelao.com/unsubscribe/token-1");
    const payload = buildCloudflareEmail({ EMAIL_FROM: "Naelao <no-reply@naelao.com>" }, { to: "a@example.test", subject: "s", html: "<p>x</p>", headers });
    expect(payload.headers).toEqual({
      "List-Unsubscribe": "<https://naelao.com/unsubscribe/token-1>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });

  it("mail without an unsubscribe URL carries no headers", () => {
    const payload = buildCloudflareEmail({}, { to: "a@example.test", subject: "s", html: "<p>x</p>" });
    expect(payload).not.toHaveProperty("headers");
  });

  it("T0-10: a token verifies only for the user and kind it was minted for", async () => {
    const token = await signUnsubscribeToken(SECRET, SCOPE);
    expect(await verifyUnsubscribeToken(SECRET, token)).toEqual(SCOPE);
    // Tampering with the payload (another user or kind) breaks the MAC.
    const [payload, mac] = token.split(".");
    const forged = Buffer.from(JSON.stringify(["tenant-a", "user-b", "run_failed"])).toString("base64url");
    expect(await verifyUnsubscribeToken(SECRET, `${forged}.${mac}`)).toBeNull();
    expect(payload).toBeTruthy();
  });

  it("T0-10: a token fails under another secret, a malformed token and an empty secret", async () => {
    const token = await signUnsubscribeToken(SECRET, SCOPE);
    expect(await verifyUnsubscribeToken("other-secret", token)).toBeNull();
    expect(await verifyUnsubscribeToken(SECRET, "not-a-token")).toBeNull();
    expect(await verifyUnsubscribeToken(SECRET, "")).toBeNull();
    await expect(signUnsubscribeToken("", SCOPE)).rejects.toThrow("unsubscribe_secret_missing");
  });
});
