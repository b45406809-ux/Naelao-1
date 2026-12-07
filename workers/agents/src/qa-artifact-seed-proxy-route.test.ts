import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import worker from "./index.js";

const tenant = "tenant-lab", platformSecret = "agents-artifact-platform-secret", qaSecret = "agents-artifact-qa-secret";

function harness() {
  const db = createFakeD1([
    "CREATE TABLE orgs(id TEXT PRIMARY KEY,status TEXT NOT NULL,qa_lab INTEGER NOT NULL DEFAULT 0)",
    "INSERT INTO orgs VALUES('tenant-lab','active',1)",
    "CREATE TABLE spaces(id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,status TEXT NOT NULL)",
    "INSERT INTO spaces VALUES('space-lab','tenant-lab','active')",
  ]);
  const forwarded: Request[] = [];
  const env = { ENVIRONMENT: "staging", QA_SEED_ENABLED: "true", QA_SEED_SECRET: qaSecret, PLATFORM_SECRET: platformSecret,
    PLATFORM_DB: db, ARTIFACT_WORKER: { async fetch(request: Request) { forwarded.push(request); return Response.json({ inserted: 1 }); } } };
  const post = async (path: string, body: unknown, overrides: { tenant?: string; secret?: string; enabled?: string; environment?: string; token?: boolean } = {}) => {
    const tenantId = overrides.tenant ?? tenant;
    return worker.fetch(new Request(`https://agents.test${path}`, { method: "POST", headers: {
      "content-type": "application/json", "x-naelao-tenant-id": tenantId,
      "x-naelao-internal-token": overrides.token === false ? "invalid" : await mintInternalToken(platformSecret, tenantId),
      "x-naelao-qa-seed-secret": overrides.secret ?? qaSecret,
    }, body: JSON.stringify(body) }), { ...env, ...(overrides.enabled ? { QA_SEED_ENABLED: overrides.enabled } : {}),
      ...(overrides.environment ? { ENVIRONMENT: overrides.environment } : {}) } as never, {} as never);
  };
  return { forwarded, post };
}

describe("Agents to Artifact QA seed forwarding", () => {
  it("rechecks the tenant gate and forwards bounded requests with a newly scoped internal token", async () => {
    const h = harness();
    const body = { space_id: "space-lab", seed_batch_id: "file-batch", rows: [{ row_id: "file-1" }] };
    for (const response of [
      await h.post("/internal/qa/seed/artifacts", body, { token: false }),
      await h.post("/internal/qa/seed/artifacts", body, { secret: "wrong" }),
      await h.post("/internal/qa/seed/artifacts", body, { tenant: "other-tenant" }),
    ]) expect(response.status).toBe(404);
    expect(h.forwarded).toHaveLength(0);
    const result = await h.post("/internal/qa/seed/artifacts", body);
    expect(result.status).toBe(200);
    expect(h.forwarded).toHaveLength(1);
    expect(new URL(h.forwarded[0]!.url).pathname).toBe("/internal/qa/seed/artifacts");
    expect(h.forwarded[0]!.headers.get("x-naelao-tenant-id")).toBe(tenant);
    expect(h.forwarded[0]!.headers.get("x-naelao-internal-token")).not.toBe("invalid");
    expect(h.forwarded[0]!.headers.get("x-naelao-qa-seed-secret")).toBe(qaSecret);
    await expect(h.forwarded[0]!.json()).resolves.toEqual(body);
  });
});
