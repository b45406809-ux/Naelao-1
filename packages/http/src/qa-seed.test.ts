import { describe, expect, it } from "vitest";
import { mintInternalToken } from "./middleware.js";
import { isQaLabTenant, verifyQaSeedRequest } from "./qa-seed.js";

const tenantId = "qa-tenant";
const platformSecret = "platform-test-secret";
const qaSecret = "separate-qa-seed-test-secret";

async function request(headers: Record<string, string> = {}) {
  return new Request("https://internal.example/seed", {
    headers: {
      "x-naelao-tenant-id": tenantId,
      "x-naelao-internal-token": await mintInternalToken(platformSecret, tenantId),
      "x-naelao-qa-seed-secret": qaSecret,
      ...headers,
    },
  });
}

describe("QA seed admission", () => {
  it("requires staging, the enabled flag, tenant-bound internal token and separate secret", async () => {
    const valid = await request();
    const environment = { environment: "staging", enabled: "true", secret: qaSecret, platformSecret };
    expect(await verifyQaSeedRequest(valid, tenantId, environment)).toBe(true);
    expect(await verifyQaSeedRequest(valid, tenantId, { ...environment, environment: "production" })).toBe(false);
    expect(await verifyQaSeedRequest(valid, tenantId, { ...environment, enabled: "false" })).toBe(false);
    expect(await verifyQaSeedRequest(valid, tenantId, { ...environment, secret: undefined })).toBe(false);
    expect(await verifyQaSeedRequest(await request({ "x-naelao-qa-seed-secret": "wrong" }), tenantId, environment)).toBe(false);
    expect(await verifyQaSeedRequest(await request({ "x-naelao-internal-token": "invalid" }), tenantId, environment)).toBe(false);
    expect(await verifyQaSeedRequest(valid, "other-tenant", environment)).toBe(false);
  });

  it("requires an active tenant explicitly marked qa_lab", async () => {
    const queries: string[] = [];
    const database = {
      prepare(sql: string) {
        queries.push(sql);
        return { bind: (id: string) => ({ first: async () => id === tenantId ? { enabled: 1 } : null }) };
      },
    } as unknown as D1Database;
    expect(await isQaLabTenant(database, tenantId)).toBe(true);
    expect(await isQaLabTenant(database, "other-tenant")).toBe(false);
    expect(queries).toHaveLength(2);
    expect(queries[0]).toContain("qa_lab=1");
  });
});
