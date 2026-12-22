import { describe, expect, it } from "vitest";
import { deriveSubkey } from "@naelao/http";
import {
  createRepositoryToken,
  verifyRepositoryToken,
} from "./repository-token.js";

describe("repository mount tokens", () => {
  it("accepts only an unexpired token for the exact repository", async () => {
    const claims = {
      tenantId: "tenant",
      spaceId: "space",
      projectId: "project",
      repoId: "project",
      exp: 2_000,
    };
    const token = await createRepositoryToken("secret", claims);
    await expect(
      verifyRepositoryToken("secret", token, "project", 1_000)
    ).resolves.toEqual(claims);
    await expect(
      verifyRepositoryToken("secret", token, "other", 1_000)
    ).resolves.toBeNull();
    await expect(
      verifyRepositoryToken("secret", token, "project", 2_000)
    ).resolves.toBeNull();
    await expect(
      verifyRepositoryToken("wrong", token, "project", 1_000)
    ).resolves.toBeNull();
  });

  it("refuses a token signed with the platform secret itself or of another type", async () => {
    const encode = (value: string) => btoa(value).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    const sign = async (secret: string, payload: string) => {
      const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      return encode(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)))));
    };
    const claims = { tenantId: "tenant", spaceId: "space", projectId: "project", repoId: "project", exp: 2_000 };
    const typed = encode(JSON.stringify({ typ: "repo-mount", ...claims }));
    await expect(verifyRepositoryToken("secret", `${typed}.${await sign("secret", typed)}`, "project", 1_000)).resolves.toBeNull();
    const derived = await deriveSubkey("secret", "repository");
    const untyped = encode(JSON.stringify(claims));
    await expect(verifyRepositoryToken("secret", `${untyped}.${await sign(derived, untyped)}`, "project", 1_000)).resolves.toBeNull();
    await expect(verifyRepositoryToken("secret", `${typed}.${await sign(derived, typed)}`, "project", 1_000)).resolves.toEqual(claims);
  });
});
