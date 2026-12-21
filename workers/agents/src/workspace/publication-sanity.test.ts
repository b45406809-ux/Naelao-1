import { describe, expect, it } from "vitest";
import { SANITY_MAX_FILE_BYTES, sanityFinding } from "./publication-sanity.js";

const bytes = (text: string) => new TextEncoder().encode(text);
// Built at run time so no secret-shaped literal sits in the repository.
const awsKey = `AKIA${"ABCDEFGHIJKLMNOP"}`;

describe("D07.P15.a publication sanity check", () => {
  it("passes ordinary files", () => {
    expect(sanityFinding("notes.md", 10, bytes("hello"))).toBeNull();
    expect(sanityFinding("data.json", 10, bytes('{"a":1}'))).toBeNull();
    expect(sanityFinding("image.png", 10, bytes(awsKey))).toBeNull();
  });
  it("flags secrets without naming them", () => {
    expect(sanityFinding("config.txt", 30, bytes(`key=${awsKey}`))).toBe("sanity_secret");
    expect(sanityFinding("id.pem.txt", 60, bytes("-----BEGIN RSA PRIVATE KEY-----\nabc"))).toBe("sanity_secret");
    expect(sanityFinding(".env", 20, bytes(`TOKEN=gh${"p_"}${"a".repeat(36)}`))).toBe("sanity_secret");
  });
  it("flags JSON that does not parse and oversize files", () => {
    expect(sanityFinding("data.json", 10, bytes("{oops"))).toBe("sanity_invalid_json");
    expect(sanityFinding("big.bin", SANITY_MAX_FILE_BYTES + 1)).toBe("sanity_file_too_large");
  });
  it("does not scan binary or oversized-for-scan content", () => {
    expect(sanityFinding("a.txt", 5, new Uint8Array([0xff, 0xfe, 0x41]))).toBeNull();
    expect(sanityFinding("a.txt", 3 * 1024 * 1024, bytes(awsKey))).toBeNull();
  });
});
