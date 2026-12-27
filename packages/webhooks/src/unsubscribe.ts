// D18.M2.4 one-click unsubscribe. The token is an HMAC over the tenant, user and kind it was minted for, so
// it can only unsubscribe that exact user from that exact kind (T0-10). Mail carries RFC 8058 headers (T0-9).

export interface UnsubscribeScope {
  tenantId: string;
  userId: string;
  kind: string;
}

const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(`unsubscribe:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function signUnsubscribeToken(secret: string, scope: UnsubscribeScope): Promise<string> {
  if (!secret) throw new Error("unsubscribe_secret_missing");
  const payload = toBase64Url(encoder.encode(JSON.stringify([scope.tenantId, scope.userId, scope.kind])));
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(payload)));
  return `${payload}.${toBase64Url(mac)}`;
}

export async function verifyUnsubscribeToken(secret: string, token: string): Promise<UnsubscribeScope | null> {
  if (!secret || token.length > 512) return null;
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const payload = token.slice(0, dot);
  let mac: Uint8Array;
  try { mac = fromBase64Url(token.slice(dot + 1)); } catch { return null; }
  const ok = await crypto.subtle.verify("HMAC", await hmacKey(secret), mac, encoder.encode(payload));
  if (!ok) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(fromBase64Url(payload))) as unknown;
    if (!Array.isArray(parsed) || parsed.length !== 3 || !parsed.every((v) => typeof v === "string" && v.length > 0)) return null;
    const [tenantId, userId, kind] = parsed as [string, string, string];
    return { tenantId, userId, kind };
  } catch {
    return null;
  }
}

/** RFC 8058 one-click headers for a marketing-free transactional notification email. */
export function unsubscribeHeaders(unsubscribeUrl: string): Record<string, string> {
  return {
    "List-Unsubscribe": `<${unsubscribeUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}
