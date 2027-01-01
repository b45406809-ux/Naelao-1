import { describe, expect, it, vi } from "vitest";
import { DEFAULT_WORKING_MODEL } from "@naelao/billing-core";
import { GatewayReasoner } from "./reasoner.js";

const model = DEFAULT_WORKING_MODEL;
const evidence = {
  id: model.slice("openrouter/".length), model, name: "GLM", contextLength: 1_000_000,
  promptPriceUsdPerToken: 1e-7, completionPriceUsdPerToken: 3e-7,
  inputModalities: ["text"], outputModalities: ["text"], supportedParameters: ["tools"],
  catalogObservedAt: new Date().toISOString(),
};

describe("D06.M2.8 cache-friendly request layout", () => {
  it("keeps the prior request as an exact prefix and appends tool history plus one tail", async () => {
    const requests: Array<Record<string, unknown>> = [];
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push(request);
      if (requests.length === 1) {
        return Response.json({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: "Bash", arguments: JSON.stringify({ command: "cat notes.txt", doing: "Checking notes" }) } }] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 2, completion_tokens: 1 } });
      }
      return Response.json({ choices: [{ message: { content: JSON.stringify({ action: "answer", text: "done" }) }, finish_reason: "stop" }], usage: { prompt_tokens: 2, completion_tokens: 1 } });
    });
    // D06.8.11: this test pins the append-only layout, which is no longer the default.
    const reasoner = new GatewayReasoner({ apiKey: "", gateway: { openRouterApiKey: "test-only" }, ctx: { spaceId: "space", agentId: "agent", model }, model, openRouterCapabilityEvidence: evidence, fetcher, messageLayout: "append_only" });
    const goal = "Read the notes";
    await reasoner.decide({ goal, level: "L2", sessionId: "run-cache-1", snapshot: { step: 1 }, candidates: [], availableOperations: [] } as never);
    await reasoner.decide({ goal, level: "L2", sessionId: "run-cache-1", snapshot: { step: 2 }, candidates: [], availableOperations: [], priorSteps: [{ name: "Bash", params: { commands: "cat notes.txt" }, ok: true, output: "notes" }] } as never);

    const firstMessages = requests[0]!.messages as Array<Record<string, unknown>>;
    const nextMessages = requests[1]!.messages as Array<Record<string, unknown>>;
    expect(nextMessages.slice(0, firstMessages.length)).toEqual(firstMessages);
    expect(nextMessages.slice(firstMessages.length).map(message => message.role)).toEqual(["assistant", "tool", "user"]);
    expect(requests[0]!.user).toMatch(/^[0-9a-f]{64}$/);
    expect(requests[1]!.user).toBe(requests[0]!.user);
    expect(requests[0]!.user).not.toBe("run-cache-1");
  });

  it("sends the operation list and each step once per transcript, not on every turn", async () => {
    const requests: Array<{ messages: Array<{ role: string; content: string }> }> = [];
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)));
      return Response.json({ choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: `call-${requests.length}`, type: "function", function: { name: "Bash", arguments: JSON.stringify({ command: `cat ${requests.length}.txt`, doing: "Reading" }) } }] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 2, completion_tokens: 1 } });
    });
    const reasoner = new GatewayReasoner({ apiKey: "", gateway: { openRouterApiKey: "test-only" }, ctx: { spaceId: "space", agentId: "agent", model }, model, openRouterCapabilityEvidence: evidence, fetcher, messageLayout: "append_only" });
    const steps: Array<Record<string, unknown>> = [];
    for (let turn = 1; turn <= 4; turn++) {
      await reasoner.decide({ goal: "Read the files", level: "L2", sessionId: "run-cache-2", snapshot: {}, candidates: [], availableOperations: ["Bash"], ...(steps.length ? { priorSteps: [...steps] } : {}) } as never);
      steps.push({ name: "Bash", params: { commands: `cat ${turn}.txt` }, ok: true, output: `result-${turn}` });
    }
    const tails = requests.map(request => JSON.parse(request.messages.at(-1)!.content));
    expect(tails[0].available_operations).toEqual(["Bash"]);
    for (const tail of tails.slice(1)) expect(tail.available_operations).toBeUndefined();
    expect(tails[3].steps_so_far.map((step: { result: string }) => step.result)).toEqual(["result-3"]);
    const whole = JSON.stringify(requests[3]!.messages);
    for (const result of ["result-1", "result-2", "result-3"]) expect(whole.split(result)).toHaveLength(2);
  });

  it("generates a distinct non-PII session id for each reasoner run when none is supplied", async () => {
    const sessionUsers: string[] = [];
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      sessionUsers.push(String((JSON.parse(String(init?.body)) as Record<string, unknown>).user));
      return Response.json({ choices: [{ message: { content: JSON.stringify({ action: "answer", text: "ok" }) }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    });
    const ask = () => new GatewayReasoner({ apiKey: "", gateway: { openRouterApiKey: "test-only" }, ctx: { spaceId: "space", agentId: "agent", model }, model, openRouterCapabilityEvidence: evidence, fetcher })
      .decide({ goal: "answer", level: "L2", snapshot: {}, candidates: [], availableOperations: [] } as never);
    await ask();
    await ask();
    expect(sessionUsers).toHaveLength(2);
    expect(sessionUsers[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(sessionUsers[1]).toMatch(/^[0-9a-f]{64}$/);
    expect(sessionUsers[0]).not.toBe(sessionUsers[1]);
  });
});
