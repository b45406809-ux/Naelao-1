// D01.W9: what the builder and product account-email outboxes share. Their delivery state machines stay with
// their tables; the envelope format, recipient hash, lease and backoff are one implementation.
export const OUTBOX_MAX_ATTEMPTS = 12;
export const OUTBOX_LEASE_SECONDS = 60;

/** 30 s, doubling per attempt, capped at 6 hours. */
export function outboxRetryDelaySeconds(attemptCount: number): number {
  return Math.min(21_600, 30 * 2 ** Math.min(Math.max(0, attemptCount - 1), 9));
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const toBase64 = (bytes: Uint8Array): string => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
const fromBase64 = (value: string): Uint8Array => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

/**
 * `v1.<nonce>.<ciphertext>` AES-256-GCM envelopes under a key derived from the platform secret. `salt` separates
 * one outbox's envelopes from another's and must never change for stored rows.
 */
export function outboxCipher(salt: string) {
  const key = async (platformSecret: string): Promise<CryptoKey> => {
    const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(platformSecret), "HKDF", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode(salt), info: new TextEncoder().encode("encrypted-outbox-payload") },
      material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
    );
  };
  return {
    async seal(platformSecret: string, payload: unknown): Promise<string> {
      const nonce = crypto.getRandomValues(new Uint8Array(12));
      const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, await key(platformSecret), new TextEncoder().encode(JSON.stringify(payload)));
      return `v1.${toBase64(nonce)}.${toBase64(new Uint8Array(encrypted))}`;
    },
    /** Throws `invalid_encrypted_payload` for a malformed envelope; the caller validates the decoded shape. */
    async open(platformSecret: string, envelope: string): Promise<unknown> {
      const [version, noncePart, ciphertextPart, extra] = envelope.split(".");
      if (version !== "v1" || !noncePart || !ciphertextPart || extra !== undefined) throw new Error("invalid_encrypted_payload");
      const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(noncePart) }, await key(platformSecret), fromBase64(ciphertextPart));
      return JSON.parse(new TextDecoder().decode(plaintext)) as unknown;
    },
  };
}
