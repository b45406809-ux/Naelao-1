import { describe, expect, it } from "vitest";
import { signHmac, verifyHmac } from "../../packages/crypto/src/index.js";
import { deriveSubkey, type KeyPurpose } from "../../packages/http/src/key-separation.js";

// D14-08 HKDF key separation. Spec: docs/specs/naelao-master-spec.md lines 5699-5702 (D14-08) and
// the D14.1 "Internal auth" row (one PLATFORM_SECRET signs internal, repository, public-action and page-client
// tokens with no domain separation). Evidence level: unit (no network, no workers).
const SECRET = "platform-secret-test-value-0123456789";
const PURPOSES: KeyPurpose[] = ["internal", "repository", "public_action", "page_client", "desk"];

describe("D14-08 deriveSubkey", () => {
  it("is deterministic for the same secret and purpose", async () => {
    expect(await deriveSubkey(SECRET, "repository")).toBe(await deriveSubkey(SECRET, "repository"));
  });

  it("gives a distinct key for every purpose", async () => {
    const keys = await Promise.all(PURPOSES.map((purpose) => deriveSubkey(SECRET, purpose)));
    expect(new Set(keys).size).toBe(PURPOSES.length);
  });

  it("never returns the raw platform secret", async () => {
    for (const purpose of PURPOSES) expect(await deriveSubkey(SECRET, purpose)).not.toBe(SECRET);
  });

  it("a MAC made with one purpose's key does not verify under another purpose or the raw secret", async () => {
    const repo = await deriveSubkey(SECRET, "repository");
    const desk = await deriveSubkey(SECRET, "desk");
    const payload = "repo:tenant-a:space-1:1700000000";
    const sig = await signHmac(payload, repo);
    expect(await verifyHmac(payload, sig, repo)).toBe(true);
    expect(await verifyHmac(payload, sig, desk)).toBe(false);
    expect(await verifyHmac(payload, sig, SECRET)).toBe(false);
  });

  it("rejects an empty secret and an unknown purpose", async () => {
    await expect(deriveSubkey("", "repository")).rejects.toThrow();
    await expect(deriveSubkey(SECRET, "unknown" as KeyPurpose)).rejects.toThrow();
  });
});
