// D01.W7: RFC 6238 TOTP (HMAC-SHA1, 30 s step, 6 digits, ±1 step window) and backup codes for builder
// two-factor sign-in. Pure functions: callers pass the clock (`nowMs`) so tests never read wall time.
// Replay protection: callers store the accepted step and pass it back as `lastUsedStep`.

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP_SECONDS = 30;
const SECRET_BYTES = 20; // 160-bit, the RFC 4226 recommended size for SHA-1
const WINDOW_STEPS = 1;
export const BACKUP_CODE_COUNT = 10;
// No 0/1/O/I so codes survive being read aloud or copied from a bad font.
const BACKUP_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Uint8Array {
  const clean = text.replace(/=+$/g, "").toUpperCase();
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of clean) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index < 0) throw new Error("invalid_base32");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
}

export function generateTotpSecret(): string {
  return base32Encode(crypto.getRandomValues(new Uint8Array(SECRET_BYTES)));
}

async function hotp(key: CryptoKey, counter: number, digits: number): Promise<string> {
  const message = new Uint8Array(8);
  // Counter is a 64-bit big-endian integer; steps here never exceed 2^32.
  new DataView(message.buffer).setUint32(4, counter >>> 0);
  new DataView(message.buffer).setUint32(0, Math.floor(counter / 0x100000000));
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary =
    ((mac[offset]! & 0x7f) << 24) |
    ((mac[offset + 1]! & 0xff) << 16) |
    ((mac[offset + 2]! & 0xff) << 8) |
    (mac[offset + 3]! & 0xff);
  return (binary % 10 ** digits).toString().padStart(digits, "0");
}

async function hmacKey(secretBase32: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", base32Decode(secretBase32), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
}

export function stepAt(nowMs: number): number {
  return Math.floor(nowMs / 1000 / STEP_SECONDS);
}

export async function totpAt(secretBase32: string, nowMs: number, options: { digits?: number } = {}): Promise<string> {
  return hotp(await hmacKey(secretBase32), stepAt(nowMs), options.digits ?? 6);
}

export type TotpResult = { ok: true; step: number } | { ok: false };

/**
 * Verifies a 6-digit code within ±1 step. `lastUsedStep` rejects any step at or before the last
 * accepted one, so a captured code cannot be replayed inside its validity window.
 */
export async function verifyTotp(
  secretBase32: string,
  code: string,
  nowMs: number,
  lastUsedStep?: number
): Promise<TotpResult> {
  if (!/^[0-9]{6}$/.test(code)) return { ok: false };
  const key = await hmacKey(secretBase32);
  const current = stepAt(nowMs);
  for (let delta = -WINDOW_STEPS; delta <= WINDOW_STEPS; delta++) {
    const step = current + delta;
    if (step < 0) continue;
    if (lastUsedStep !== undefined && step <= lastUsedStep) continue;
    const expected = await hotp(key, step, 6);
    let diff = 0;
    for (let i = 0; i < 6; i++) diff |= expected.charCodeAt(i) ^ code.charCodeAt(i);
    if (diff === 0) return { ok: true, step };
  }
  return { ok: false };
}

export function otpauthUri(input: { secret: string; accountLabel: string }): string {
  const label = encodeURIComponent(`Naelao:${input.accountLabel}`).replace(/%3A/gi, ":");
  return `otpauth://totp/${label}?secret=${input.secret}&issuer=Naelao&algorithm=SHA1&digits=6&period=30`;
}

export function generateBackupCodes(): string[] {
  const codes = new Set<string>();
  while (codes.size < BACKUP_CODE_COUNT) {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    let raw = "";
    for (const byte of bytes) raw += BACKUP_ALPHABET[byte % BACKUP_ALPHABET.length];
    codes.add(`${raw.slice(0, 4)}-${raw.slice(4)}`);
  }
  return [...codes];
}

/** Codes are stored as SHA-256 of the normalised form; only the hash is persisted. */
export async function hashBackupCode(code: string): Promise<string> {
  const normalised = code.replace(/[\s-]/g, "").toUpperCase();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normalised));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
