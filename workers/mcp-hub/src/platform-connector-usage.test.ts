import { describe, expect, it, vi } from "vitest";
import { verifyInternalRequest } from "@naelao/http";
import { reservePlatformKeyUsage } from "./index.js";

describe("platform connector usage receipts", () => {
  it("writes v2 per-invocation, tenant-signed, provider-attributed unpriced events", async () => {
    const requests: Request[] = [];
    const env = { PLATFORM_SECRET: "test-secret", BILLING_WORKER: { fetch: vi.fn(async (request: Request) => {
      requests.push(request);
      return Response.json({ recorded: true }, { status: 201 });
    }) } } as never;
    await reservePlatformKeyUsage(env, "tenant-a", "space-a", "pipedream");
    await reservePlatformKeyUsage(env, "tenant-a", "space-a", "pipedream");

    expect(requests).toHaveLength(2);
    const first = await requests[0]!.clone().json() as Record<string, unknown>;
    const second = await requests[1]!.json() as Record<string, unknown>;
    expect(first).toMatchObject({ schema_version: 2, event_type: "platform_connector_key", quantity: 1, unit: "invocations",
      space_id: "space-a", connector_provider: "pipedream", payer_kind: "unknown", decision: "allowed" });
    expect(first.idempotency_key).not.toBe(second.idempotency_key);
    expect(await verifyInternalRequest(requests[0]!, "tenant-a", "test-secret")).toBe(true);
  });
});
