// D01.W7: sealed TOTP secrets and the 2FA step-up challenge token.
//
// The challenge is deliberately NOT a JWT: /verify and the router accept any JWT signed with
// JWT_SECRET and a matching token version, so a challenge in JWT form would pass as a session.
// It uses its own key, its own prefix, a short lifetime and a fixed payload shape.

const CHALLENGE_PREFIX = "tc1";
const CHALLENGE_TTL_MS = 5 * 60 * 1000;

function b64urlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error("invalid_base64url");
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

async function sealingKey(platformSecret: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(platformSecret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("naelao-totp-secret-v1"), info: new TextEncoder().encode("sealed-totp-secret") },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

/** Seals a base32 TOTP secret for storage. The user id is bound as associated data. */
export async function sealTotpSecret(secretBase32: string, userId: string, platformSecret: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(`totp-secret:${userId}`) },
    await sealingKey(platformSecret),
    new TextEncoder().encode(secretBase32)
  );
  return `v1.${b64urlEncode(iv)}.${b64urlEncode(new Uint8Array(ciphertext))}`;
}

export async function openTotpSecret(sealed: string, userId: string, platformSecret: string): Promise<string> {
  const [version, ivPart, ctPart, extra] = sealed.split(".");
  if (version !== "v1" || !ivPart || !ctPart || extra !== undefined) throw new Error("invalid_sealed_secret");
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64urlDecode(ivPart), additionalData: new TextEncoder().encode(`totp-secret:${userId}`) },
    await sealingKey(platformSecret),
    b64urlDecode(ctPart)
  );
  return new TextDecoder().decode(plaintext);
}

async function challengeKey(jwtSecret: string): Promise<CryptoKey> {
  const derived = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`naelao-totp-challenge-v1\u0000${jwtSecret}`));
  return crypto.subtle.importKey("raw", derived, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function issueTotpChallenge(userId: string, jwtSecret: string, nowMs: number): Promise<string> {
  const payload = b64urlEncode(new TextEncoder().encode(JSON.stringify({ sub: userId, exp: nowMs + CHALLENGE_TTL_MS })));
  const signed = `${CHALLENGE_PREFIX}.${payload}`;
  const sig = await crypto.subtle.sign("HMAC", await challengeKey(jwtSecret), new TextEncoder().encode(signed));
  return `${signed}.${b64urlEncode(new Uint8Array(sig))}`;
}

/** Returns the user id when the challenge is authentic and unexpired, otherwise null. */
export async function verifyTotpChallenge(token: string, jwtSecret: string, nowMs: number): Promise<string | null> {
  const parts = typeof token === "string" ? token.split(".") : [];
  if (parts.length !== 3 || parts[0] !== CHALLENGE_PREFIX) return null;
  let sig: Uint8Array;
  try {
    sig = b64urlDecode(parts[2]!);
  } catch {
    return null;
  }
  const valid = await crypto.subtle.verify(
    "HMAC",
    await challengeKey(jwtSecret),
    sig,
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
  );
  if (!valid) return null;
  let claims: { sub?: unknown; exp?: unknown };
  try {
    claims = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1]!)));
  } catch {
    return null;
  }
  if (typeof claims.sub !== "string" || typeof claims.exp !== "number" || nowMs >= claims.exp) return null;
  return claims.sub;
}
