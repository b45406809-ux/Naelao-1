// D14-08 caller migration: the group-mention dispatch token is signed and verified with the HKDF
// "internal" subkey of PLATFORM_SECRET, never with the raw platform secret.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const source = readFileSync(join(__dirname, "index.ts"), "utf8");
const block = (start: string) => source.slice(source.indexOf(start), source.indexOf(start) + 1400);

describe("D14-08 group mention dispatch token key separation", () => {
  it("the minter derives the internal subkey before signing", () => {
    const minter = block("async function mintGroupMentionDispatchToken");
    expect(minter).toMatch(/deriveSubkey\(secret, "internal"\)/);
    expect(minter).not.toMatch(/signHmac\(payload, secret\)/);
  });
  it("the verifier derives the same subkey before checking", () => {
    const verifier = block("async function verifyGroupMentionDispatch");
    expect(verifier).toMatch(/deriveSubkey\(secret, "internal"\)/);
    expect(verifier).not.toMatch(/verifyHmac\(payload, match\[6\], secret\)/);
  });
  it("index.ts imports the key-separation primitive from packages/http", () => {
    expect(source).toMatch(/import \{[^}]*deriveSubkey[^}]*\} from "@naelao\/http"/);
  });
});
