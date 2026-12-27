import { describe, expect, it } from "vitest";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

// The activity log refuses a space_assistant row that names a project.
describe("agent activity scope", () => {
  const send = async (assistantScope: string) => {
    let body: Record<string, unknown> = {};
    const self = { env: { PLATFORM_SECRET: "s", SPACES_WORKER: { fetch: async (r: Request) => { body = await r.json() as Record<string, unknown>; return new Response(); } } },
      internalHeaders: async () => ({ "x-naelao-tenant-id": "t" }) };
    await (NaelaoAgentDO.prototype as unknown as { logAgentActivity(...args: unknown[]): Promise<void> })
      .logAgentActivity.call(self, "space", "t", "agent", "run_completed", { projectId: "p", assistantScope });
    return body["project_id"];
  };

  it("names a project only for scopes that may", async () => {
    expect(await send("space_assistant")).toBeNull();
    expect(await send("project_assistant")).toBe("p");
  });
});
