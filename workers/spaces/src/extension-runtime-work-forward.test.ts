import { signInternalRequest, verifyInternalRequest } from "@naelao/http";
import { describe, expect, it } from "vitest";
import spacesWorker from "./index.js";

const secret = "runtime-work-forward-secret";

describe("installed handler runtime lease", () => {
  it("reaches the Space with a token the Space accepts", async () => {
    let accepted: boolean | undefined;
    const env = {
      PLATFORM_SECRET: secret,
      SPACE_DO: { idFromName: (name: string) => name, get: () => ({ fetch: async (request: Request) => {
        accepted = await verifyInternalRequest(request, "tenant-a", secret);
        return Response.json({ acquired: true }, { status: 201 });
      } }) },
      PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => ({ id: "space-a" }) }) }) },
    } as never;
    // Signed the way the agents worker signs it: bound to this method and path.
    const request = await signInternalRequest(new Request("http://spaces-worker/internal/extensions/runtime-work", {
      method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a" },
      body: JSON.stringify({ action: "acquire", tenantId: "tenant-a", spaceId: "space-a", projectId: "p", instanceId: "i", workId: "w", workKind: "channel" }),
    }), secret);
    expect((await spacesWorker.fetch(request, env)).status).toBe(201);
    expect(accepted).toBe(true);
  });
});
