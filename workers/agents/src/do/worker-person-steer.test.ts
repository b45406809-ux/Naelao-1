import { describe, expect, it } from "vitest";
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

const secret = "person-steer-secret", tenantId = "tenant-a";

async function send(rows: Array<{ configuration_json: string }>) {
  const forwarded: unknown[] = [];
  const self = {
    env: { PLATFORM_SECRET: secret },
    ctx: { storage: { sql: { exec: () => ({ toArray: () => rows }) } } },
    internalHeaders: async (tenant: string) => ({ "x-naelao-tenant-id": tenant, "x-naelao-internal-token": await mintInternalToken(secret, tenant) }),
    handleSteerWorker: async (request: Request) => { forwarded.push(await request.json()); return Response.json({ status: "requested" }); },
  };
  const handle = (NaelaoAgentDO.prototype as unknown as { handlePersonSteerWorker(request: Request): Promise<Response> }).handlePersonSteerWorker;
  const response = await handle.call(self, await signInternalRequest(new Request("http://agent-do/internal/sub-agents/steer", { method: "POST",
    headers: { "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": await mintInternalToken(secret, tenantId) },
    body: JSON.stringify({ spaceId: "s", actorId: "u", workerId: "w", message: "use euros" }) }), secret));
  return { response, forwarded };
}

describe("a person's message to a running worker", () => {
  it("goes down the planner's checked path with the worker's own Project", async () => {
    const { response, forwarded } = await send([{ configuration_json: JSON.stringify({ projectId: "p1" }) }]);
    expect(response.status).toBe(200);
    expect(forwarded).toEqual([expect.objectContaining({ spaceId: "s", projectId: "p1", actorId: "u", workerId: "w",
      command: expect.objectContaining({ action: "instruct", instruction: "use euros" }) })]);
  });

  it("is refused when the worker is not running", async () => {
    const { response, forwarded } = await send([]);
    expect(response.status).toBe(409);
    expect(forwarded).toEqual([]);
  });
});
