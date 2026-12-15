import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { app } from "./index.js";
import { rehearsalStepLabel, summarizeRehearsal } from "./rehearsal.js";

// Rehearse (dry run) edge route: who may rehearse a bot, and what reaches the AgentDO. The DO's
// own rehearsal mode (interception and classification) is covered in script-engine/rehearsal-loop.test.ts.
const secret = "rehearsal-route-secret";
const spaceId = "space-a", projectId = "project-a", tenantId = "tenant-a", userId = "user-a";

function harness(options: { projectRole?: "owner" | "editor" | "viewer"; orgRole?: string; doStatus?: number } = {}) {
  const doCalls: Array<{ path: string; name: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
  const env = {
    PLATFORM_SECRET: secret,
    PLATFORM_DB: { prepare: (sql: string) => ({ bind: (..._args: unknown[]) => ({ first: async () =>
      sql.includes("SELECT name, config_json FROM spaces") ? null
        : sql.includes("FROM spaces") ? { id: spaceId }
        : sql.includes("FROM org_members") ? { role: options.orgRole ?? "owner" } : null }) }) },
    SPACES_WORKER: { async fetch(input: Request | string) {
      const request = typeof input === "string" ? new Request(input) : input;
      if (new URL(request.url).pathname.endsWith("/assistant-access")) return Response.json({ effective_role: options.projectRole ?? "viewer", authorization_revision: 1 });
      return Response.json({ project_id: projectId, name: "Pia" });
    } },
    NAELAO_AGENT_DO: { idFromName: (name: string) => name, get: (name: string) => ({ fetch: async (request: Request) => {
      doCalls.push({ path: new URL(request.url).pathname, name, headers: Object.fromEntries(request.headers), body: await request.json() as Record<string, unknown> });
      if (options.doStatus) return Response.json({ error_code: "quota_exceeded", message: "Out of credits" }, { status: options.doStatus });
      return Response.json({ rehearsal: true, run_id: "r1", answer: "I would book it.", tokens_used: 42, steps: [
        { name: "web.search", params: { q: "flights" }, mode: "alone", reason: "allowed" },
        { name: "stripe.charge", params: { amount: 120 }, mode: "asks_you", reason: "needs_approval" },
      ] });
    } }) },
  } as never;
  return { env, doCalls };
}

async function post(env: never, role: string, body: Record<string, unknown>) {
  return app.request(`/spaces/${spaceId}/rehearsals`, { method: "POST", headers: { "content-type": "application/json",
    "x-naelao-tenant-id": tenantId, "x-naelao-user-id": userId, "x-naelao-role": role,
    "x-naelao-internal-token": await mintInternalToken(secret, tenantId) }, body: JSON.stringify(body) }, env);
}

describe("POST /spaces/:spaceId/rehearsals", () => {
  it("rehearses a Project bot for a Space owner in a throwaway AgentDO and summarizes the plan", async () => {
    const h = harness();
    const response = await post(h.env, "owner", { prompt: "Book my flight", project_id: projectId, bot_name: "Pia" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      asks: 1, executed: false, answer: "I would book it.", tokens_used: 42,
      summary: "With these settings Pia would ask you once, at stripe charge.",
      steps: [{ name: "web.search", mode: "alone" }, { name: "stripe.charge", mode: "asks_you" }],
    });
    expect(h.doCalls).toHaveLength(1);
    expect(h.doCalls[0]!.path).toBe("/script/rehearse");
    expect(h.doCalls[0]!.name).toContain("rehearsal:");
    expect(h.doCalls[0]!.headers["x-naelao-internal-token"]).toBeTruthy();
    expect(h.doCalls[0]!.body).toMatchObject({ goal: "Book my flight", projectId, agentId: "naelao-agent", userId });
  });

  it("lets a Project owner who is not a Space admin rehearse their bot", async () => {
    const h = harness({ projectRole: "owner", orgRole: "member" });
    expect((await post(h.env, "member", { prompt: "Hi", project_id: projectId })).status).toBe(200);
  });

  it.each([["viewer"], ["editor"]] as const)("refuses a Project %s and never reaches the model", async (role) => {
    const h = harness({ projectRole: role, orgRole: "member" });
    expect((await post(h.env, "member", { prompt: "Hi", project_id: projectId })).status).toBe(403);
    expect(h.doCalls).toHaveLength(0);
  });

  it("requires Space owner/admin for a Space-level worker", async () => {
    const member = harness({ orgRole: "member" });
    expect((await post(member.env, "member", { prompt: "Hi", agent_id: "custom-1" })).status).toBe(403);
    expect(member.doCalls).toHaveLength(0);
    const owner = harness();
    expect((await post(owner.env, "owner", { prompt: "Hi", agent_id: `${spaceId}:custom-1` })).status).toBe(200);
    expect(owner.doCalls[0]!.body).toMatchObject({ agentId: "custom-1" });
  });

  it("rejects an empty or oversized prompt, and passes billing refusals through", async () => {
    const h = harness();
    expect((await post(h.env, "owner", { prompt: "  ", project_id: projectId })).status).toBe(400);
    expect((await post(h.env, "owner", { prompt: "x".repeat(2_001), project_id: projectId })).status).toBe(400);
    expect(h.doCalls).toHaveLength(0);
    const broke = harness({ doStatus: 402 });
    const response = await post(broke.env, "owner", { prompt: "Hi", project_id: projectId });
    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({ error_code: "quota_exceeded" });
  });
});

describe("summarizeRehearsal", () => {
  const step = (name: string, mode: "alone" | "asks_you", reason = mode === "alone" ? "allowed" : "needs_approval") =>
    ({ name, params: {}, mode, reason }) as never;
  it("describes each outcome in one line", () => {
    expect(summarizeRehearsal("Pia", [])).toBe("With these settings Pia would answer without taking any action.");
    expect(summarizeRehearsal("Pia", [step("web.search", "alone")])).toBe("With these settings Pia would do it alone, in one step.");
    expect(summarizeRehearsal("Pia", [step("a", "alone"), step("b", "alone")])).toBe("With these settings Pia would do all 2 steps alone.");
    expect(summarizeRehearsal("Pia", [step("web.search", "alone"), step("payment", "asks_you")])).toBe("With these settings Pia would ask you once, at payment.");
    expect(summarizeRehearsal("", [step("email.send", "asks_you"), step("ask", "asks_you", "question"), step("stripe.create_payment", "asks_you")]))
      .toBe("With these settings this bot would ask you 3 times, at email send, a question and stripe create payment.");
    expect(rehearsalStepLabel({ name: "app.addTodo", reason: "app_tool" })).toBe("add todo");
  });
});
