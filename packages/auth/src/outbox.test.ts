import { describe, expect, it } from "vitest";
import { outboxCipher, outboxRetryDelaySeconds } from "./outbox.js";

describe("account email outbox primitives", () => {
  it("opens its own envelopes and no other outbox's", async () => {
    const builder = outboxCipher("a"), product = outboxCipher("b");
    const sealed = await builder.seal("secret", { token: "t" });
    expect(sealed).toMatch(/^v1\./);
    expect(await builder.open("secret", sealed)).toEqual({ token: "t" });
    await expect(product.open("secret", sealed)).rejects.toThrow();
    await expect(builder.open("secret", "v2.x.y")).rejects.toThrow("invalid_encrypted_payload");
  });
  it("backs off from 30 seconds to 6 hours", () => {
    expect([1, 2, 10, 12].map(outboxRetryDelaySeconds)).toEqual([30, 60, 15360, 15360]);
  });
});
