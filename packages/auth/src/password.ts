// D01.W9: the single password hasher for builder accounts (workers/auth) and product end users
// (workers/spaces). PBKDF2-SHA256 at 100,000 iterations: the Cloudflare Workers WebCrypto ceiling.
// Records written by the builder hasher before the `algorithm` tag existed still verify.

export const PBKDF2_ITERATIONS = 100_000;
export const PBKDF2_ALGORITHM = "pbkdf2-sha256-100k" as const;
export const MAX_PASSWORD_BYTES = 1024;
const SALT_BYTES = 32;
const HEX_64 = /^[0-9a-f]{64}$/i;

export interface PasswordHash {
  hash: string; // hex-encoded 32-byte derived key
  salt: string; // hex-encoded 32-byte random salt
  iterations: number;
  /** Absent on records written before the tag existed (builder accounts). */
  algorithm?: typeof PBKDF2_ALGORITHM;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/.{2}/g) ?? [], (h) => parseInt(h, 16));
}

function passwordBytes(password: string): Uint8Array {
  return new TextEncoder().encode(password);
}

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", passwordBytes(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, key, 256);
  return new Uint8Array(bits);
}

export async function hashPassword(password: string): Promise<PasswordHash> {
  if (typeof password !== "string") throw new Error("invalid_password");
  if (passwordBytes(password).byteLength > MAX_PASSWORD_BYTES) throw new Error("password_too_large");
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const derived = await derive(password, salt, PBKDF2_ITERATIONS);
  return { hash: toHex(derived), salt: toHex(salt), iterations: PBKDF2_ITERATIONS, algorithm: PBKDF2_ALGORITHM };
}

function parseRecord(stored: string | PasswordHash): PasswordHash | null {
  let value: unknown = stored;
  if (typeof stored === "string") {
    try {
      value = JSON.parse(stored);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object") return null;
  const record = value as Partial<PasswordHash>;
  if (typeof record.hash !== "string" || !HEX_64.test(record.hash)) return null;
  if (typeof record.salt !== "string" || !HEX_64.test(record.salt)) return null;
  if (!Number.isSafeInteger(record.iterations) || (record.iterations as number) < 1 || (record.iterations as number) > PBKDF2_ITERATIONS) return null;
  if (record.algorithm !== undefined && record.algorithm !== PBKDF2_ALGORITHM) return null;
  return record as PasswordHash;
}

/** Returns false, never throws, for any malformed or unknown record. */
export async function verifyPassword(password: string, stored: string | PasswordHash): Promise<boolean> {
  if (typeof password !== "string") return false;
  if (passwordBytes(password).byteLength > MAX_PASSWORD_BYTES) return false;
  const record = parseRecord(stored);
  if (!record) return false;
  let derived: Uint8Array;
  try {
    derived = await derive(password, fromHex(record.salt), record.iterations);
  } catch {
    return false;
  }
  const expected = fromHex(record.hash);
  if (derived.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < derived.length; i++) diff |= derived[i]! ^ expected[i]!;
  return diff === 0;
}
