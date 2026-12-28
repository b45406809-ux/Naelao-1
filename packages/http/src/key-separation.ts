// D14-08 HKDF key separation. One PLATFORM_SECRET must not sign tokens for different purposes, so each purpose
// derives its own key with HKDF-SHA256 and a purpose-bound info string. Spec: docs/specs/naelao-master-spec.md
// lines 5699-5702 (D14-08). Callers use the returned hex string as the HMAC secret for signHmac/verifyHmac.

export const KEY_PURPOSES = ["internal", "repository", "public_action", "page_client", "desk"] as const;
export type KeyPurpose = (typeof KEY_PURPOSES)[number];

const SALT = "naelao-key-separation-v1";
const encoder = new TextEncoder();

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// The same few (secret, purpose) pairs are derived on every internal request; deriving once per isolate keeps that
// off the CPU of a busy Durable Object (D12.8.10). Bounded so a rotating secret cannot grow it.
const derived = new Map<string, Promise<string>>();

export async function deriveSubkey(secret: string, purpose: KeyPurpose): Promise<string> {
  if (typeof secret !== "string" || !secret) throw new Error("hkdf_secret_required");
  if (!(KEY_PURPOSES as readonly string[]).includes(purpose)) throw new Error("hkdf_purpose_unknown");
  const id = `${purpose}\n${secret}`;
  let made = derived.get(id);
  if (!made) {
    if (derived.size >= 32) derived.clear();
    derived.set(id, made = derive(secret, purpose));
    made.catch(() => derived.delete(id));
  }
  return made;
}

async function derive(secret: string, purpose: KeyPurpose): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: encoder.encode(SALT), info: encoder.encode(`naelao/${purpose}/v1`) },
    key,
    256
  );
  return toHex(new Uint8Array(bits));
}
