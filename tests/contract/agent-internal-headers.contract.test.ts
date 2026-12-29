import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import agentportWorker from "../../workers/agentport/src/index.js";
import { app as agentsApp } from "../../workers/agents/src/index.js";
import { agentPort } from "../../workers/agents/src/communications/telnyx-agentport.js";
import { read, sourceFiles } from "./helpers/repo";

// Slice 1 (internal-hmac.contract.test.ts) covered the signed string and the router/spaces `x-naelao-*` spelling.
// The agents side uses TWO spellings of the same scheme:
//   x-naelao-tenant-id    + x-naelao-internal-token     (agents' own /internal/* routes, spaces, billing, ...)
//   x-agentport-tenant-id + x-agentport-internal-token  (agents/auth/mcp-hub/sandboxes -> AGENTPORT_WORKER)
// Mixing them (tenant header of one family, token header of the other) is a silent 403 on both sides.

const SECRET = "contract-secret";
const files = [...sourceFiles("workers"), ...sourceFiles("packages")];

describe("producers: no mintInternalToken call pairs a token header with the OTHER family's tenant header", () => {
  const calls: Array<{ file: string; line: number; family: "agentport" | "naelao" | "other" }> = [];
  const problems: string[] = [];
  for (const file of files) {
    const src = read(file);
    for (const m of src.matchAll(/mintInternalToken\(/g)) {
      const at = m.index as number;
      const line = src.slice(0, at).split("\n").length;
      const before = src.slice(Math.max(0, at - 260), at);
      const window = src.slice(Math.max(0, at - 1100), at + 300);
      const tokenHeader = /["']x-(agentport|naelao)-internal-token["']\s*[,:\]]?[^"']*$/.exec(before)?.[1];
      if (!tokenHeader) { calls.push({ file, line, family: "other" }); continue; }
      const tenantFamilies = new Set([...window.matchAll(/["']x-(agentport|naelao)-tenant-id["']/g)].map((x) => x[1]));
      // The tenant header is sometimes set earlier (`headers.set(...)`), so absence is not an error; a tenant header of the
      // OTHER family with none of this family nearby is.
      const foreign = [...tenantFamilies].filter((f) => f !== tokenHeader);
      if (foreign.length && !tenantFamilies.has(tokenHeader)) problems.push(`${file}:${line} x-${tokenHeader}-internal-token paired with x-${foreign.join(",")}-tenant-id`);
      calls.push({ file, line, family: tokenHeader as "agentport" | "naelao" });
    }
  }
  it("no call site mixes the two header families", () => {
    expect(problems).toEqual([]);
  });

  it("scans a meaningful number of producers in both families", () => {
    expect(calls.filter((c) => c.family === "naelao").length).toBeGreaterThan(50);
    expect(calls.filter((c) => c.family === "agentport").length).toBeGreaterThanOrEqual(10);
  });

  it("every file that references the agentport token header also sends the agentport tenant header (and vice versa)", () => {
    const bad = files.filter((f) => {
      const src = read(f);
      return src.includes("x-agentport-internal-token") !== src.includes("x-agentport-tenant-id");
    });
    expect(bad).toEqual([]);
  });

  it("every service-binding call to AGENTPORT_WORKER in a file uses the agentport spelling, never the x-naelao pair, for identity", () => {
    const offenders: string[] = [];
    for (const file of files) {
      const src = read(file);
      for (const m of src.matchAll(/AGENTPORT_WORKER\??\.fetch\(/g)) {
        const window = src.slice(Math.max(0, (m.index as number) - 1200), (m.index as number) + 300);
        if (/x-naelao-internal-token/.test(window) && !/x-agentport-internal-token/.test(window)) offenders.push(`${file}:${src.slice(0, m.index).split("\n").length}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("verifiers: the header spelling a verifier reads matches the family its callers send", () => {
  const verifiers: Array<{ file: string; line: number; token: string; tenant: string }> = [];
  for (const file of files) {
    const src = read(file);
    // D14-07: verifiers pass the request; a fourth argument names a token header other than the x-naelao one.
    for (const m of src.matchAll(/verifyInternalRequest\(\s*(?:c\.req\.raw|request|req)\s*,\s*[\w.]+\s*,\s*[\w.]+(?:\s*,\s*["']([a-z-]+)["'])?\s*\)/g)) {
      const at = m.index as number;
      const before = src.slice(Math.max(0, at - 260), at);
      const tenantHeaders = [...before.matchAll(/(?:header|headers\.get)\(\s*["'](x-(?:agentport|naelao)-tenant-id)["']/g)].map((x) => x[1] as string);
      verifiers.push({ file, line: src.slice(0, at).split("\n").length, token: m[1] ?? "x-naelao-internal-token", tenant: tenantHeaders[tenantHeaders.length - 1] ?? "(not nearby)" });
    }
  }
  it("finds the agents (naelao spelling) and agentport (agentport spelling) verifiers", () => {
    expect(verifiers.filter((v) => v.file.startsWith("workers/agents/")).length).toBeGreaterThan(20);
    expect(verifiers.filter((v) => v.file.startsWith("workers/agentport/")).map((v) => `${v.file}:${v.token}:${v.tenant}`).sort()).toEqual([
      "workers/agentport/src/core/routes.ts:x-agentport-internal-token:x-agentport-tenant-id",
      "workers/agentport/src/index.ts:x-agentport-internal-token:x-agentport-tenant-id",
    ]);
  });

  it("every verifier pairs a token header with the tenant header of its own family", () => {
    const mismatched = verifiers.filter((v) => v.tenant !== "(not nearby)" && v.token.replace("internal-token", "tenant-id") !== v.tenant);
    expect(mismatched).toEqual([]);
  });
});

describe("real producer -> real verifier across the agents/agentport boundary", () => {
  it("the agents worker's AgentPort call headers pass the agentport worker's HMAC gate; the x-naelao spelling of the same token does not", async () => {
    let captured: Request | undefined;
    const env = {
      PLATFORM_SECRET: SECRET,
      AGENTPORT_WORKER: { fetch: async (request: Request) => { captured = request; return Response.json({ ok: true }); } },
    };
    await agentPort(env as never, "tenant-1", "/services", "POST", { bogus: true });
    expect(captured).toBeDefined();
    expect(captured?.headers.get("x-agentport-tenant-id")).toBe("tenant-1");
    expect(captured?.headers.get("x-agentport-internal-token")).toMatch(/^t=\d+,n=[^,]+,v2=[0-9a-f]{64}$/);

    // v2 covers the method, path and body, so the produced request itself is what gets sent.
    const call = (request: Request) => agentportWorker.fetch(request,
      { PLATFORM_SECRET: SECRET, PLATFORM_DB: {}, AGENTPORT_JWT_SECRET: "j", ENVIRONMENT: "test" } as never, { waitUntil() {}, passThroughOnException() {} } as never);
    const changed = (edit: (headers: Headers) => void) => {
      const request = new Request(captured!.clone());
      edit(request.headers);
      return call(request);
    };

    const accepted = await call(captured!.clone() as Request);
    expect(accepted.status).toBe(400); // past the gate: invalid_service_manifest
    expect(await accepted.json()).toMatchObject({ error_code: "invalid_service_manifest" });

    const wrongFamily = await changed((headers) => {
      headers.set("x-naelao-tenant-id", "tenant-1");
      headers.set("x-naelao-internal-token", headers.get("x-agentport-internal-token")!);
      headers.delete("x-agentport-tenant-id");
      headers.delete("x-agentport-internal-token");
    });
    expect(wrongFamily.status).toBe(403);
    const wrongTenant = await changed((headers) => headers.set("x-agentport-tenant-id", "tenant-2"));
    expect(wrongTenant.status).toBe(403);
  });

  it("the agents worker's own /internal routes accept the x-naelao spelling and refuse the x-agentport spelling", async () => {
    const token = await mintInternalToken(SECRET, "tenant-1");
    const send = (headers: Record<string, string>) => agentsApp.fetch(new Request("https://agents/internal/phone-extension-dispatch", {
      method: "POST", headers: { "content-type": "application/json", ...headers }, body: "not json",
    }), { PLATFORM_SECRET: SECRET, ENVIRONMENT: "test" } as never, { waitUntil() {}, passThroughOnException() {} } as never);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const forbidden = await send({ "x-agentport-tenant-id": "tenant-1", "x-agentport-internal-token": token });
    expect(forbidden.status).toBe(403);
    const pastGate = await send({ "x-naelao-tenant-id": "tenant-1", "x-naelao-internal-token": token });
    quiet.mockRestore();
    expect(pastGate.status).not.toBe(403);
  });
});
