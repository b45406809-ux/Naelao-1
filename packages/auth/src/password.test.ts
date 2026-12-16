import { describe, expect, it } from "vitest";
import { MAX_PASSWORD_BYTES, PBKDF2_ITERATIONS, hashPassword, verifyPassword, type PasswordHash } from "./password.js";

// D01.W9: one hasher for builder and product accounts (spec D01 section, ordered item 9).
// Stored records written by the old builder hasher have no `algorithm` field; they must still verify.

describe("unified password hasher (D01.W9)", () => {
  it("writes an algorithm-tagged PBKDF2-SHA256 record at the Workers iteration cap", async () => {
    const record = await hashPassword("correct horse battery");
    expect(record.algorithm).toBe("pbkdf2-sha256-100k");
    expect(record.iterations).toBe(PBKDF2_ITERATIONS);
    expect(PBKDF2_ITERATIONS).toBe(100_000);
    expect(record.salt).toMatch(/^[0-9a-f]{64}$/);
    expect(record.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("uses a fresh salt per hash", async () => {
    const a = await hashPassword("same-password-1");
    const b = await hashPassword("same-password-1");
    expect(a.salt).not.toBe(b.salt);
    expect(a.hash).not.toBe(b.hash);
  });

  it("verifies the right password and rejects a wrong one", async () => {
    const record = await hashPassword("correct horse battery");
    expect(await verifyPassword("correct horse battery", JSON.stringify(record))).toBe(true);
    expect(await verifyPassword("correct horse batterY", JSON.stringify(record))).toBe(false);
  });

  it("verifies a legacy builder record that has no algorithm field", async () => {
    const fresh = await hashPassword("legacy-password-ok");
    const legacy = { hash: fresh.hash, salt: fresh.salt, iterations: 100_000 };
    expect(await verifyPassword("legacy-password-ok", JSON.stringify(legacy))).toBe(true);
    expect(await verifyPassword("legacy-password-no", JSON.stringify(legacy))).toBe(false);
  });

  it("refuses to hash a password above the 1024-byte builder limit before any KDF work", async () => {
    expect(MAX_PASSWORD_BYTES).toBe(1024);
    await expect(hashPassword("a".repeat(1025))).rejects.toThrow("password_too_large");
  });

  it("returns false (never throws) for malformed, oversized-iteration or non-hex records", async () => {
    const good = await hashPassword("some-password-x");
    const bad: unknown[] = [
      "not json at all",
      JSON.stringify({ ...good, iterations: 600_000 }),
      JSON.stringify({ ...good, hash: "zz".repeat(32) }),
      JSON.stringify({ ...good, salt: "00" }),
      JSON.stringify({ ...good, iterations: 0 }),
      "",
    ];
    for (const stored of bad) {
      expect(await verifyPassword("some-password-x", stored as string)).toBe(false);
    }
  });

  it("rejects a record whose algorithm tag is unknown", async () => {
    const good: PasswordHash = await hashPassword("tag-check-password");
    expect(await verifyPassword("tag-check-password", JSON.stringify({ ...good, algorithm: "md5" }))).toBe(false);
  });
});
