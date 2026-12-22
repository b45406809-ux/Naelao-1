import { afterEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { mintInternalToken, verifyInternalToken } from "@naelao/http";
import { read, sourceFiles } from "./helpers/repo";

// Inter-worker identity: every internal call carries `x-naelao-tenant-id` + `x-naelao-internal-token`
// (`t=<ms>,v1=<hmac-sha256 hex of "internal:<tenant>:<ms>">`). The token is minted by
// @naelao/http `mintInternalToken` in most workers, signed by the router's proxy through the shared v2 signer, and verified
// by `verifyInternalToken` (packages/http) or a second hand-written verifier in modal-host.
// A change to the signed string or header format on any one side silently turns every call into 403.

const SECRET = "contract-secret";
afterEach(() => vi.useRealTimers());

describe("internal token: minter <-> verifier", () => {
  it("a minted token verifies for its tenant only", async () => {
    const token = await mintInternalToken(SECRET, "tenant-1");
    expect(token).toMatch(/^t=\d{1,16},v1=[0-9a-f]{64}$/);
    expect(await verifyInternalToken(token, "tenant-1", SECRET)).toBe(true);
    expect(await verifyInternalToken(token, "tenant-2", SECRET)).toBe(false);
    expect(await verifyInternalToken(token, "tenant-1", "other-secret")).toBe(false);
  });

  it("is rejected after the 60 second freshness window", async () => {
    const token = await mintInternalToken(SECRET, "tenant-1");
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 61_000);
    expect(await verifyInternalToken(token, "tenant-1", SECRET)).toBe(false);
  });

  it("an independent implementation of the documented scheme (what the router and modal-host do) verifies", async () => {
    const ts = Date.now().toString();
    const sig = createHmac("sha256", SECRET).update(`internal:tenant-9:${ts}`).digest("hex");
    expect(await verifyInternalToken(`t=${ts},v1=${sig}`, "tenant-9", SECRET)).toBe(true);
  });
});

describe("every hand-rolled signer/verifier uses the same signed string and header format", () => {
  const files = [...sourceFiles("workers"), ...sourceFiles("packages")].filter((f) => !f.includes("/dist/"));
  const withScheme = files.filter((f) => read(f).includes("`internal:${")).sort();

  it("the set of files that spell out the `internal:<tenant>:<ts>` string is exactly the known one (add new signers deliberately)", () => {
    expect(withScheme).toEqual([
      "packages/http/src/middleware.ts",
      "workers/modal-host/src/host.ts",
    ]);
  });

  it("router proxy signs with the shared v2 signer after setting x-naelao-tenant-id (D14-07)", () => {
    const router = read("workers/router/src/index.ts");
    expect(router).toContain('headers.set("x-naelao-tenant-id", claims.tid)');
    expect(router).toContain("return worker.fetch(await signInternalRequest(forwarded, platformSecret))");
    // Only a body too large or unsized to buffer still gets a v1 token, from the shared minter.
    expect(router).toContain('forwarded.headers.set("x-naelao-internal-token", await mintInternalToken(platformSecret, claims.tid))');
  });

  it("modal-host verifier parses the same `t=`/`v1=` fields and 60s window as packages/http", () => {
    const host = read("workers/modal-host/src/host.ts");
    expect(host).toContain("`internal:${tenantId}:${timestamp}`");
    expect(host).toContain('part.startsWith("t=")');
    expect(host).toContain('part.startsWith("v1=")');
    expect(host).toContain("> 60_000");
  });

  it("the shared verifier middleware reads the two headers the producers set", () => {
    const mw = read("packages/http/src/middleware.ts");
    expect(mw).toContain('c.req.header("x-naelao-tenant-id")');
    expect(mw).toContain('headerName = "x-naelao-internal-token"');
    expect(mw).toContain("request.headers.get(headerName)");
    expect(mw).toContain("verifyInternalRequest(c.req.raw, tenantId, secret)");
  });
});
