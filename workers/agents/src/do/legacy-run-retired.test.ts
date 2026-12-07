import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

describe("retired ReAct run route", () => {
  it("returns 410 without invoking the legacy handler", async () => {
    const storage = createDOStorage();
    const agent = new NaelaoAgentDO({ storage, id: { toString: () => "agent-do" } } as never,
      { PLATFORM_SECRET: "test-secret" } as never);
    (agent as unknown as { ensureInit(): void }).ensureInit();
    const response = await agent.fetch(new Request("http://agent-do/run", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ goal: "must not dispatch" }) }));
    expect(response.status).toBe(410);
    expect(await response.json()).toEqual({ error_code: "legacy_run_retired", message: "Use /script/run" });
  });
});
