import { describe, expect, it } from "vitest";
import { mintInternalTokenV2 } from "./internal-token-v2.js";
import { mintInternalToken, verifyInternalRequest } from "./middleware.js";


describe("verifyInternalRequest (D14-07 dual accept)", () => {
  const url = "http://service/v1/things?x=1";
  const headers = async (token: string) => ({ "x-naelao-internal-token": token, "x-naelao-user-id": "u1", "x-naelao-role": "owner" });
  const binding = { tenantId: "t1", userId: "u1", role: "owner", method: "POST", path: "/v1/things?x=1", body: new Uint8Array([0, 255, 128]) };

  it("checks a v2 token against the raw bytes and leaves the body readable", async () => {
    const token = await mintInternalTokenV2("secret", binding);
    const request = new Request(url, { method: "POST", headers: await headers(token), body: new Uint8Array([0, 255, 128]) });
    expect(await verifyInternalRequest(request, "t1", "secret")).toBe(true);
    expect((await request.arrayBuffer()).byteLength).toBe(3);
    // Bytes that decode to the same replacement text are still a different body.
    const other = new Request(url, { method: "POST", headers: await headers(token), body: new Uint8Array([0, 254, 128]) });
    expect(await verifyInternalRequest(other, "t1", "secret")).toBe(false);
  });

  it("refuses a v2 token when the body was already read, and still accepts v1", async () => {
    const token = await mintInternalTokenV2("secret", binding);
    const read = new Request(url, { method: "POST", headers: await headers(token), body: new Uint8Array([0, 255, 128]) });
    await read.arrayBuffer();
    expect(await verifyInternalRequest(read, "t1", "secret")).toBe(false);
    const old = new Request(url, { method: "POST", headers: await headers(await mintInternalToken("secret", "t1")) });
    expect(await verifyInternalRequest(old, "t1", "secret")).toBe(true);
    expect(await verifyInternalRequest(old, "t2", "secret")).toBe(false);
  });
});
