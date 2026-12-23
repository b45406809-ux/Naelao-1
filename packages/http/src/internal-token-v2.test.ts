import { describe, expect, it } from "vitest";
import { mintInternalTokenV2 } from "./internal-token-v2.js";
import { mintInternalToken, signInternalRequest, verifyInternalRequest, upgradeInternalRequest, resignForwardedRequest } from "./middleware.js";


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

describe("signInternalRequest (D14-07)", () => {
  it("binds identity and body, so a swapped role or body is refused", async () => {
    const signed = await signInternalRequest(new Request("http://service/v1/things?x=1", {
      method: "POST", headers: { "x-naelao-tenant-id": "t1", "x-naelao-role": "member" }, body: "{}",
    }), "secret");
    expect(await verifyInternalRequest(signed.clone(), "t1", "secret")).toBe(true);
    const swapped = new Request(signed.clone(), { headers: { ...Object.fromEntries(signed.headers), "x-naelao-role": "owner" } });
    expect(await verifyInternalRequest(swapped, "t1", "secret")).toBe(false);
    const edited = new Request(signed.url, { method: "POST", headers: signed.headers, body: '{"a":1}' });
    expect(await verifyInternalRequest(edited, "t1", "secret")).toBe(false);
    expect(await signed.text()).toBe("{}");
  });
});

describe("upgradeInternalRequest", () => {
  const request = async (tenant: string, tokenTenant: string) => new Request("https://w/p", { method: "POST", body: "b",
    headers: { "x-naelao-tenant-id": tenant, "x-naelao-internal-token": await mintInternalToken("s", tokenTenant) } });
  it("signs a valid v1 request again and leaves a token for another tenant alone", async () => {
    const upgraded = await upgradeInternalRequest(await request("t", "t"), "s");
    expect(upgraded.headers.get("x-naelao-internal-token")).toMatch(/v2=/);
    expect(await verifyInternalRequest(upgraded, "t", "s")).toBe(true);
    const port = await upgradeInternalRequest(new Request("https://w/p", { headers: { "x-agentport-tenant-id": "t",
      "x-agentport-internal-token": await mintInternalToken("s", "t") } }), "s");
    expect(await verifyInternalRequest(port, "t", "s", "x-agentport-internal-token")).toBe(true);
    expect(port.headers.get("x-agentport-internal-token")).toMatch(/v2=/);
    const other = await request("t", "space-x");
    expect(await upgradeInternalRequest(other, "s")).toBe(other);
  });
});

describe("unsigned-body token for large uploads", () => {
  const upload = () => new Request("https://w/up", { method: "POST", body: "data", headers: { "x-naelao-tenant-id": "t" } });
  it("verifies without reading the body, stays unsigned when forwarded, and binds the path", async () => {
    const signed = await signInternalRequest(upload(), "s", "x-naelao-internal-token", { unsignedBody: true });
    const token = signed.headers.get("x-naelao-internal-token")!;
    expect(token).toMatch(/,b=unsigned$/);
    await signed.text();
    expect(await verifyInternalRequest(signed, "t", "s")).toBe(true);
    const moved = new Request("https://w/other", { method: "POST", headers: signed.headers });
    expect(await verifyInternalRequest(moved, "t", "s")).toBe(false);
    const forwarded = await resignForwardedRequest(new Request("https://w/next", { method: "POST", headers: signed.headers, body: "x" }), "s");
    expect(forwarded.headers.get("x-naelao-internal-token")).toMatch(/,b=unsigned$/);
  });
  it("cannot be made from a fully signed token, or the reverse", async () => {
    const full = await signInternalRequest(upload(), "s");
    const flipped = new Headers(full.headers);
    flipped.set("x-naelao-internal-token", `${full.headers.get("x-naelao-internal-token")},b=unsigned`);
    expect(await verifyInternalRequest(new Request("https://w/up", { method: "POST", headers: flipped, body: "other" }), "t", "s")).toBe(false);
    const loose = await signInternalRequest(upload(), "s", "x-naelao-internal-token", { unsignedBody: true });
    const stripped = new Headers(loose.headers);
    stripped.set("x-naelao-internal-token", loose.headers.get("x-naelao-internal-token")!.replace(",b=unsigned", ""));
    expect(await verifyInternalRequest(new Request("https://w/up", { method: "POST", headers: stripped, body: "data" }), "t", "s")).toBe(false);
  });
});

describe("an environment that has moved to v2", () => {
  it("refuses a v1 token and still takes the same request once signed", async () => {
    const vars = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env;
    const env = vars.INTERNAL_TOKEN_V1;
    vars.INTERNAL_TOKEN_V1 = "reject";
    try {
      const request = new Request("https://x/internal/y", { headers: { "x-naelao-tenant-id": "t1", "x-naelao-internal-token": await mintInternalToken("s", "t1") } });
      expect(await verifyInternalRequest(request, "t1", "s")).toBe(false);
      expect(await verifyInternalRequest(await upgradeInternalRequest(request, "s"), "t1", "s")).toBe(true);
    } finally { if (env === undefined) delete vars.INTERNAL_TOKEN_V1; else vars.INTERNAL_TOKEN_V1 = env; }
  });
});
