import { describe, expect, it } from "vitest";
import {
  BACKUP_CODE_COUNT,
  base32Decode,
  base32Encode,
  generateBackupCodes,
  generateTotpSecret,
  hashBackupCode,
  otpauthUri,
  totpAt,
  verifyTotp,
} from "./totp.js";

// D01.W7 TOTP 2FA for builders (spec D01 section, ordered item 7). Clock is injected, never Date.now().
// Expected values are the RFC 6238 Appendix B SHA-1 vectors; the secret is the ASCII "12345678901234567890".

const RFC_SECRET_B32 = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("TOTP core (RFC 6238)", () => {
  it.each([
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
    [20000000000, "65353130"],
  ])("matches the 8-digit RFC vector at t=%i", async (seconds, expected) => {
    expect(await totpAt(RFC_SECRET_B32, seconds * 1000, { digits: 8 })).toBe(expected);
  });

  it("produces 6-digit codes by default as the last six digits of the same value", async () => {
    expect(await totpAt(RFC_SECRET_B32, 59_000)).toBe("287082");
  });

  it("accepts the current step and one step either side, rejects two steps away", async () => {
    const now = 1_111_111_111_000; // step 37037037
    const code = await totpAt(RFC_SECRET_B32, now);
    expect((await verifyTotp(RFC_SECRET_B32, code, now)).ok).toBe(true);
    const prev = await totpAt(RFC_SECRET_B32, now - 30_000);
    expect((await verifyTotp(RFC_SECRET_B32, prev, now)).ok).toBe(true);
    const next = await totpAt(RFC_SECRET_B32, now + 30_000);
    expect((await verifyTotp(RFC_SECRET_B32, next, now)).ok).toBe(true);
    const twoAway = await totpAt(RFC_SECRET_B32, now - 60_000);
    // Only fails if it does not collide with a code inside the window (one-in-a-million check).
    if (twoAway !== code && twoAway !== prev && twoAway !== next) {
      expect((await verifyTotp(RFC_SECRET_B32, twoAway, now)).ok).toBe(false);
    }
  });

  it("rejects a code that was already used in the same or an earlier step (replay)", async () => {
    const now = 1_111_111_111_000;
    const code = await totpAt(RFC_SECRET_B32, now);
    const first = await verifyTotp(RFC_SECRET_B32, code, now);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const replay = await verifyTotp(RFC_SECRET_B32, code, now, first.step);
    expect(replay.ok).toBe(false);
  });

  it("rejects malformed codes without computing a match", async () => {
    const now = 59_000;
    for (const bad of ["", "12345", "1234567", "12a456", " 287082", "28708 2"]) {
      expect((await verifyTotp(RFC_SECRET_B32, bad, now)).ok).toBe(false);
    }
  });

  it("uses a mock clock: the same code is valid at t and not at t + 5 minutes", async () => {
    const code = await totpAt(RFC_SECRET_B32, 59_000);
    expect((await verifyTotp(RFC_SECRET_B32, code, 59_000)).ok).toBe(true);
    expect((await verifyTotp(RFC_SECRET_B32, code, 59_000 + 5 * 60_000)).ok).toBe(false);
  });
});

describe("TOTP secrets and enrollment helpers", () => {
  it("round-trips base32 and rejects invalid alphabet", () => {
    const bytes = new TextEncoder().encode("12345678901234567890");
    expect(base32Encode(bytes)).toBe(RFC_SECRET_B32);
    expect(new TextDecoder().decode(base32Decode(RFC_SECRET_B32))).toBe("12345678901234567890");
    expect(() => base32Decode("NOT*VALID")).toThrow();
  });

  it("generates 160-bit random secrets that differ on each call", () => {
    const a = generateTotpSecret();
    const b = generateTotpSecret();
    expect(a).toMatch(/^[A-Z2-7]{32}$/);
    expect(a).not.toBe(b);
  });

  it("builds an otpauth URI with the issuer and account label, percent-encoded", () => {
    const uri = otpauthUri({ secret: RFC_SECRET_B32, accountLabel: "builder+1@example.com" });
    expect(uri.startsWith("otpauth://totp/Naelao:builder%2B1%40example.com?")).toBe(true);
    expect(uri).toContain(`secret=${RFC_SECRET_B32}`);
    expect(uri).toContain("issuer=Naelao");
    expect(uri).toContain("algorithm=SHA1&digits=6&period=30");
  });
});

describe("backup codes", () => {
  it("issues the documented number of unique codes in XXXX-XXXX form", () => {
    const codes = generateBackupCodes();
    expect(codes).toHaveLength(BACKUP_CODE_COUNT);
    expect(BACKUP_CODE_COUNT).toBe(10);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  });

  it("hashes codes case- and dash-insensitively so users can type them loosely", async () => {
    const plain = await hashBackupCode("ab3d-ef7g");
    expect(await hashBackupCode("AB3DEF7G")).toBe(plain);
    expect(await hashBackupCode(" ab3d-ef7g ")).toBe(plain);
    expect(plain).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashBackupCode("ab3d-ef7h")).not.toBe(plain);
  });
});
