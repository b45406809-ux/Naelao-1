import { describe, expect, it } from "vitest";
import { signJwt } from "@naelao/auth";
import { issueTotpChallenge, openTotpSecret, sealTotpSecret, verifyTotpChallenge } from "./totp-box.js";

// D01.W7: TOTP secrets are sealed at rest; the 2FA step-up challenge is a separate token format so an
// access JWT (or a challenge) can never be replayed as the other. Mock clock throughout.

const PLATFORM = "test-platform-secret";
const JWT = "test-jwt-secret";
const T0 = 1_800_000_000_000;

describe("sealed TOTP secret at rest", () => {
  it("round-trips for the same user and platform secret", async () => {
    const sealed = await sealTotpSecret("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", "user-1", PLATFORM);
    expect(sealed).not.toContain("GEZDGNBVGY3TQ");
    expect(await openTotpSecret(sealed, "user-1", PLATFORM)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  });

  it("refuses to open a sealed secret for a different user (AAD binding)", async () => {
    const sealed = await sealTotpSecret("GEZDGNBVGY3TQOJQ", "user-1", PLATFORM);
    await expect(openTotpSecret(sealed, "user-2", PLATFORM)).rejects.toThrow();
  });

  it("refuses to open with a different platform secret", async () => {
    const sealed = await sealTotpSecret("GEZDGNBVGY3TQOJQ", "user-1", PLATFORM);
    await expect(openTotpSecret(sealed, "user-1", "other-secret")).rejects.toThrow();
  });
});

describe("2FA step-up challenge", () => {
  it("verifies a fresh challenge to the same user", async () => {
    const token = await issueTotpChallenge("user-1", JWT, T0);
    expect(await verifyTotpChallenge(token, JWT, T0 + 60_000)).toBe("user-1");
  });

  it("expires after five minutes on the mock clock", async () => {
    const token = await issueTotpChallenge("user-1", JWT, T0);
    expect(await verifyTotpChallenge(token, JWT, T0 + 5 * 60_000 + 1)).toBeNull();
  });

  it("rejects a tampered payload or a wrong signing secret", async () => {
    const token = await issueTotpChallenge("user-1", JWT, T0);
    const [version, payload, sig] = token.split(".");
    const forged = `${version}.${btoa(JSON.stringify({ sub: "user-2", exp: T0 + 600_000 })).replace(/=+$/, "")}.${sig}`;
    expect(await verifyTotpChallenge(forged, JWT, T0)).toBeNull();
    expect(await verifyTotpChallenge(token, "wrong-secret", T0)).toBeNull();
    expect(payload).toBeTruthy();
  });

  it("does not accept an ordinary access JWT as a challenge", async () => {
    const access = await signJwt(
      { sub: "user-1", tid: "org-1", email: "a@example.com", role: "owner", scopes: ["api:access"], tv: 0 },
      JWT,
      300
    );
    expect(await verifyTotpChallenge(access, JWT, T0)).toBeNull();
  });
});
