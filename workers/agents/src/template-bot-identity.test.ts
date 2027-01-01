import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import worker from "./index.js";
import { NaelaoAgentDO } from "./do/NaelaoAgentDO.js";
import { loadAgentConfig, writeAgentConfig, type AgentConfig } from "./script-engine/agent-config.js";
import { DEFAULT_NAELAO_AGENT } from "./script-engine/profiles.js";

const SECRET = "template-bot-identity-secret";
const ROLE = "You are the receptionist. Offer two free times.";

/** The agent id a run is dispatched with. The Agent DO is a stub that records its request. */
async function runAgentId(project: { default_agent_id: string | null } | null, body: Record<string, unknown> = {}): Promise<unknown> {
  let dispatched: { agentId?: string } | undefined;
  const response = await worker.fetch(new Request("https://agents.test/spaces/space-1/sessions/sess-1/agent/run", {
    method: "POST",
    headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-user-id": "owner-1", "x-naelao-role": "owner",
      "x-naelao-internal-token": await mintInternalToken(SECRET, "tenant-a"), prefer: "respond-sync" },
    body: JSON.stringify({ goal: "say what you do", ...body }),
  }), {
    PLATFORM_SECRET: SECRET,
    OPENROUTER_API_KEY: "synthetic-openrouter-key",
    PLATFORM_DB: { prepare(sql: string) { return { bind: () => ({
      first: async () => sql.includes("FROM spaces") ? { id: "space-1", tenant_id: "tenant-a", status: "active" }
        : sql.includes("FROM orgs") ? { plan_tier: "enterprise" } : sql.includes("usage_events") ? { total: 0 } : null,
    }) }; } },
    NAELAO_AGENT_DO: { idFromName: (name: string) => ({ toString: () => name }), get: () => ({ fetch: async (request: Request) => {
      dispatched = await request.json() as { agentId?: string };
      return Response.json({ level: "L1", result: { ok: true, output: "hi", tokens_used: 1 }, notes: [] });
    } }) },
    ANALYTICS: { writeDataPoint() {} },
    SPACES_WORKER: { fetch: async (request: Request) => {
      const url = new URL(request.url), path = url.pathname;
      if (path.endsWith("/agent-use")) return Response.json({ allowed: url.searchParams.get("agent_id") !== "someone-elses" });
      if (path.endsWith("/compact-scope")) return Response.json({ project_id: "bot-1", owned_by_caller: true, private_scratchpad: false });
      if (path.endsWith("/projects/bot-1") && project) return Response.json(project);
      return new Response("not found", { status: 404 });
    } },
    KNOWLEDGE_WORKER: { fetch: async () => new Response("not found", { status: 404 }) },
  } as never, { waitUntil() {}, passThroughOnException() {} } as never);
  if (response.status === 403) return { refused: await response.json(), dispatched };
  expect(response.status).toBe(200);
  return dispatched?.agentId;
}

describe("a run with no named agent uses the bot's own", () => {
  it("runs the project's default agent", async () => {
    expect(await runAgentId({ default_agent_id: "agent-receptionist" })).toBe("agent-receptionist");
    expect(await runAgentId({ default_agent_id: "agent-receptionist" }, { project_id: "bot-1" })).toBe("agent-receptionist");
  });
  it("keeps an agent the caller named, and the default assistant for a bot without its own", async () => {
    expect(await runAgentId({ default_agent_id: "agent-receptionist" }, { agent_definition_id: "space-1:other" })).toBe("other");
    expect(await runAgentId({ default_agent_id: null })).toBe("naelao-agent");
    expect(await runAgentId(null)).toBe("naelao-agent");
  });
  it("refuses another bot's agent before anything is started", async () => {
    expect(await runAgentId({ default_agent_id: "agent-receptionist" }, { agent_definition_id: "someone-elses" }))
      .toEqual({ refused: expect.objectContaining({ error_code: "agent_not_allowed" }), dispatched: undefined });
  });
});

function bucket() {
  const objects = new Map<string, string>();
  return { put: async (key: string, value: string | Uint8Array) => { objects.set(key, typeof value === "string" ? value : new TextDecoder().decode(value)); return { etag: "1" }; },
    get: async (key: string) => {
      const value = objects.get(key);
      if (value === undefined) return null;
      const bytes = new TextEncoder().encode(value);
      return { size: bytes.byteLength, arrayBuffer: async () => bytes.buffer, etag: "1" };
    },
    head: async () => null, delete: async () => {} } as unknown as R2Bucket;
}

function heal(r2: R2Bucket, definitions: unknown[] = []): Promise<AgentConfig | null> {
  const self = { env: { PLATFORM_SECRET: SECRET, SPACES_WORKER: { fetch: async () => Response.json({ data: definitions }) } },
    internalHeaders: async (tenantId: string) => ({ "x-naelao-tenant-id": tenantId }) };
  const prototype = NaelaoAgentDO.prototype as unknown as Record<string, (...args: unknown[]) => Promise<AgentConfig | null>>;
  Object.setPrototypeOf(self, prototype);
  return prototype.loadAgentConfigHealed!.call(self, r2, "space-1", "agent-receptionist", undefined, "tenant-a");
}

describe("template bots created before the fix are repaired on read", () => {
  it("replaces the Space Assistant identity", async () => {
    const r2 = bucket();
    await writeAgentConfig(r2, "space-1", "agent-receptionist", { ...DEFAULT_NAELAO_AGENT.config, systemPrompt: ROLE });
    const healed = await heal(r2);
    expect(healed?.agentsMd).not.toContain("Space Assistant");
    expect(healed?.systemPrompt).toBe(ROLE);
    expect((await loadAgentConfig(r2, "space-1", "agent-receptionist"))?.agentsMd).toBe(healed?.agentsMd);
  });
  it("writes the missing configuration from the bot's saved instructions", async () => {
    const r2 = bucket();
    const healed = await heal(r2, [{ id: "agent-receptionist", name: "Receptionist Agent", config: { system_prompt: ROLE } }]);
    expect(healed).toMatchObject({ systemPrompt: ROLE });
    expect(healed?.agentsMd).toContain("Name: Receptionist");
    expect((await loadAgentConfig(r2, "space-1", "agent-receptionist"))?.systemPrompt).toBe(ROLE);
  });
  it("leaves other agents unprovisioned and edited rules alone", async () => {
    expect(await heal(bucket(), [{ id: "agent-receptionist", name: "Custom", config: { system_prompt: ROLE, tools: [] } }])).toBeNull();
    const r2 = bucket();
    await writeAgentConfig(r2, "space-1", "agent-receptionist", { ...DEFAULT_NAELAO_AGENT.config, agentsMd: "# My rules", systemPrompt: ROLE });
    expect((await heal(r2))?.agentsMd).toBe("# My rules");
  });
});
