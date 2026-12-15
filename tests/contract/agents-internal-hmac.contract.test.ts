import { describe, expect, it } from "vitest";
import { verifyInternalToken } from "@naelao/http";
import { workflowHeaders } from "../../workers/agents/src/workflows/workflow-host.js";

const SECRET = "agents-internal-hmac-contract-secret";

describe("Agents workflow internal request headers", () => {
  it("mints a tenant-bound token beside the matching tenant header", async () => {
    const headers = await workflowHeaders({
      PLATFORM_SECRET: SECRET,
      SPACES_WORKER: {} as Fetcher,
    }, "tenant-a", "actor-a");

    expect(headers["content-type"]).toBe("application/json");
    expect(headers["x-naelao-tenant-id"]).toBe("tenant-a");
    expect(headers["x-naelao-user-id"]).toBe("actor-a");
    const token = headers["x-naelao-internal-token"];
    expect(token).toMatch(/^t=\d{1,16},v1=[0-9a-f]{64}$/);
    expect(await verifyInternalToken(token, headers["x-naelao-tenant-id"], SECRET)).toBe(true);
    expect(await verifyInternalToken(token, "tenant-b", SECRET)).toBe(false);
  });

  it("keeps credentials in the internal-token header and omits an absent actor", async () => {
    const headers = await workflowHeaders({
      PLATFORM_SECRET: SECRET,
      SPACES_WORKER: {} as Fetcher,
    }, "tenant-a");

    expect(headers["x-naelao-user-id"]).toBeUndefined();
    expect(Object.keys(headers).sort()).toEqual([
      "content-type",
      "x-naelao-internal-token",
      "x-naelao-tenant-id",
    ]);
    expect(Object.values(headers)).not.toContain(SECRET);
  });
});
