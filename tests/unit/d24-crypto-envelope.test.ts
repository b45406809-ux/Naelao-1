import { describe, expect, it } from "vitest";
import {
  decrypt,
  decryptAuthenticated,
  deriveKek,
  encrypt,
  encryptAuthenticated,
  generateDek,
  signHmac,
  unwrapDek,
  verifyHmac,
  wrapDek,
} from "@naelao/crypto";

// D24.M7 crypto: envelope round-trip, wrong-key failure, wrapped DEK round-trip, HMAC tamper detection.

describe("crypto envelope contracts (D24-05)", () => {
  it("round-trips plaintext through encrypt and decrypt with the same DEK", async () => {
    const dek = await generateDek();
    const envelope = await encrypt("hello tenant data", dek);
    await expect(decrypt(envelope, dek)).resolves.toBe("hello tenant data");
  });

  it("fails to decrypt with a different DEK", async () => {
    const envelope = await encrypt("secret", await generateDek());
    await expect(decrypt(envelope, await generateDek())).rejects.toThrow();
  });

  it("authenticated envelopes reject a wrong DEK, wrong associated data and tampered ciphertext", async () => {
    const dek = await generateDek();
    const envelope = await encryptAuthenticated("payload", dek, "space:s1");
    await expect(decryptAuthenticated(envelope, dek, "space:s1")).resolves.toBe("payload");
    await expect(decryptAuthenticated(envelope, await generateDek(), "space:s1")).rejects.toThrow();
    await expect(decryptAuthenticated(envelope, dek, "space:s2")).rejects.toThrow();
    const tampered = { ...envelope, ciphertext: flipFirstChar(envelope.ciphertext) };
    await expect(decryptAuthenticated(tampered, dek, "space:s1")).rejects.toThrow();
  });

  it("round-trips a wrapped DEK and rejects unwrapping with the wrong KEK", async () => {
    const dek = await generateDek();
    const kek = await deriveKek("platform-secret-for-tests-0001", "tenant-a");
    const wrapped = await wrapDek(dek, kek);
    const unwrapped = await unwrapDek(wrapped, kek);
    const roundTrip = await encryptAuthenticated("check", unwrapped, "aad");
    await expect(decryptAuthenticated(roundTrip, dek, "aad")).resolves.toBe("check");
    const otherKek = await deriveKek("platform-secret-for-tests-0001", "tenant-b");
    await expect(unwrapDek(wrapped, otherKek)).rejects.toThrow();
  });

  it("HMAC verifies the exact payload and rejects a tampered payload or wrong secret", async () => {
    const signature = await signHmac("order:42", "secret-one");
    await expect(verifyHmac("order:42", signature, "secret-one")).resolves.toBe(true);
    await expect(verifyHmac("order:43", signature, "secret-one")).resolves.toBe(false);
    await expect(verifyHmac("order:42", signature, "secret-two")).resolves.toBe(false);
  });
});

function flipFirstChar(value: string): string {
  const first = value[0] === "A" ? "B" : "A";
  return first + value.slice(1);
}
