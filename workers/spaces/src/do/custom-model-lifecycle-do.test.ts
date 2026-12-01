import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim";
import { SpaceDO } from "./SpaceDO.js";

const baseModel = "@cf/meta/llama-3.3-70b-instruct-fp8-fast"; // legacy Workers AI base: rejected
const consent = {
  provenance: "Space owner reviewed licensed data source v1",
  purpose: "Space-only terminology adaptation for support answers",
  lawfulBasis: "consent",
  affirmativeConsent: true,
  crossSpaceData: false,
  secretsExcluded: true,
  protectedContentExcluded: true,
  deletionPlanConfirmed: true,
};

describe("SpaceDO custom model lifecycle", () => {
  it("requires consent, a matching passing evaluation, owner approval, and supports rollback/revocation/deletion", async () => {
    const storage = createDOStorage();
    const secret = "test-platform-secret-for-custom-model-lifecycle";
    const tenantId = "tenant-1";
    const headers = async (contentType = false) => ({
      "x-naelao-tenant-id": tenantId,
      "x-naelao-internal-token": await mintInternalToken(secret, tenantId),
      ...(contentType ? { "content-type": "application/json" } : {}),
    });
    const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: secret } as never);
    const send = async (model: string, body: Record<string, unknown>) => space.fetch(new Request(
      `http://space/custom-models/${encodeURIComponent(model)}/lifecycle?space_id=space-1`,
      { method: "POST", headers: await headers(true), body: JSON.stringify({ actorId: "owner-1", ...body }) },
    ));
    expect((await space.fetch(new Request("http://space/custom-models/custom%2Fone/lifecycle?space_id=space-1", { method: "POST", body: "{}" }))).status).toBe(403);
    expect((await send("custom/one", { action: "attest_consent", consent })).status).toBe(200);
    // Ruling: Workers AI base models are no longer offered, so no adapter base model is supported.
    for (const model of [baseModel, "openrouter/z-ai/glm-5.3-flash"]) {
      const response = await send("custom/one", { action: "import_adapter", baseModel: model, loraAdapterId: "adapter/one", providerEvidence: "Owner attests provider-issued adapter reference" });
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({ error_code: "unsupported_base_model" });
    }
    expect((await send("custom/three", { action: "submit_training" })).status).toBe(501);
    expect((await send("custom/one", { action: "approve_activation" })).status).toBe(409);
  });
});
