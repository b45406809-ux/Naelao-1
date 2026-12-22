import { signHmac, verifyHmac } from "@naelao/crypto";
import { deriveSubkey } from "./key-separation.js";

// D14-07 internal token v2. The MAC binds tenant, user, role, method, path (with query), a SHA-256 of the body and
// a random nonce, and uses the HKDF "internal" subkey (D14-08). Header: `t=<ms>,n=<32 hex>,v2=<64 hex>`.
// Spec: docs/specs/naelao-master-spec.md line 5699. Single-use enforcement of the nonce needs a shared store and
// is not done here (see the report); the nonce is bound so a captured token cannot be edited to another request.

export const INTERNAL_TOKEN_WINDOW_MS = 60_000;

export interface InternalTokenBinding {
  tenantId: string;
  userId: string;
  role: string;
  method: string;
  /** Request pathname plus query string, exactly as received. */
  path: string;
  /** Raw request body, as text or bytes; empty for body-less requests. `null` leaves the body unsigned, for
   *  uploads too large to buffer (owner ruling 2026-12-23); the token then carries `b=unsigned`. */
  body: string | ArrayBuffer | Uint8Array | null;
}

const encoder = new TextEncoder();

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function bodyDigest(body: InternalTokenBinding["body"]): Promise<string> {
  if (body === null) return "UNSIGNED-PAYLOAD"; // never a hex digest, so the two forms cannot be swapped
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", typeof body === "string" ? encoder.encode(body) : body)));
}

async function signaturePayload(binding: InternalTokenBinding, ts: string, nonce: string): Promise<string> {
  return JSON.stringify([
    "internal-v2",
    binding.tenantId,
    binding.userId,
    binding.role,
    binding.method.toUpperCase(),
    binding.path,
    await bodyDigest(binding.body),
    ts,
    nonce,
  ]);
}

export function isInternalTokenV2(header: string | undefined): boolean {
  return typeof header === "string" && /(?:^|,)v2=/.test(header);
}

export function hasUnsignedBody(header: string | undefined): boolean {
  return typeof header === "string" && header.split(",").includes("b=unsigned");
}

export async function mintInternalTokenV2(
  secret: string,
  binding: InternalTokenBinding,
  nowMs: number = Date.now()
): Promise<string> {
  const ts = nowMs.toString();
  const nonce = toHex(crypto.getRandomValues(new Uint8Array(16)));
  const key = await deriveSubkey(secret, "internal");
  const sig = await signHmac(await signaturePayload(binding, ts, nonce), key);
  return `t=${ts},n=${nonce},v2=${sig}${binding.body === null ? ",b=unsigned" : ""}`;
}

export async function verifyInternalTokenV2(
  header: string | undefined,
  binding: InternalTokenBinding,
  secret: string,
  nowMs: number = Date.now()
): Promise<boolean> {
  if (!header || header.length > 256 || !secret) return false;
  const fields = new Map<string, string>();
  for (const field of header.split(",")) {
    const eq = field.indexOf("=");
    if (eq <= 0) return false;
    fields.set(field.slice(0, eq), field.slice(eq + 1));
  }
  const unsigned = fields.get("b") === "unsigned";
  if (fields.size !== (unsigned ? 4 : 3)) return false;
  const ts = fields.get("t") ?? "";
  const nonce = fields.get("n") ?? "";
  const sig = fields.get("v2") ?? "";
  if (!/^\d{1,16}$/.test(ts) || !/^[0-9a-f]{32}$/.test(nonce) || !/^[0-9a-f]{64}$/i.test(sig)) return false;
  const timestamp = Number(ts);
  if (!Number.isSafeInteger(timestamp) || Math.abs(nowMs - timestamp) > INTERNAL_TOKEN_WINDOW_MS) return false;
  const key = await deriveSubkey(secret, "internal");
  return verifyHmac(await signaturePayload(unsigned ? { ...binding, body: null } : { ...binding, body: binding.body ?? "" }, ts, nonce), sig, key);
}
