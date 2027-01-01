// P30.01: a run's record includes the steps of the helpers it started.
import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { NaelaoAgentDO } from "./NaelaoAgentDO.js";

describe("helpers in the run record", () => {
  it("reads each helper's saved steps from its own object", async () => {
    const storage = createDOStorage();
    const asked: string[] = [];
    const namespace = { idFromName: (name: string) => name, get: (name: string) => ({ fetch: async (request: Request) => {
      asked.push(`${name} ${new URL(request.url).pathname}`);
      return Response.json({ trace: [{ seq: 0, phase: "run", name: "search", ts: 1 }] });
    } }) };
    const agent = new NaelaoAgentDO({ storage, id: { toString: () => "agent-do" }, waitUntil: () => undefined } as never,
      { PLATFORM_SECRET: "made-up", NAELAO_AGENT_DO: namespace } as never);
    (agent as unknown as { ensureInit(): void }).ensureInit();
    storage.sql.exec("INSERT INTO sub_agents (id, parent_run_id, goal, attempt, configuration_json) VALUES ('h1', 'r1', 'find it', 2, ?)", JSON.stringify({ spaceId: "s1" }));
    const response = await agent.fetch(new Request("http://agent/runs/r1/trace"));
    const body = await response.json() as { helpers: Array<{ id: string; goal: string; trace: unknown[] }> };
    expect(body.helpers).toMatchObject([{ id: "h1", goal: "find it" }]);
    expect(body.helpers[0]!.trace).toHaveLength(2);
    expect(asked).toEqual(["sub:s1:h1 /runs/h1/trace", "sub:s1:h1 /runs/h1:attempt:2/trace"]);
  });
});
