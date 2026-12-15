import { describe, expect, it } from "vitest";
import { app, type AgentsEnv } from "../../workers/agents/src/index.js";
import { mintInternalToken } from "@naelao/http";

const SECRET = "owner-voice-route-secret";
const TENANT = "tenant-voice";
const execCtx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

async function requestTicket(configJson: string, role = "owner", tenantActive = true) {
  let sessionChecks = 0;
  const env = {
    PLATFORM_SECRET: SECRET,
    PLATFORM_DB: { prepare: (sql: string) => ({ bind: () => ({ first: async () => sql.includes("SELECT s.id FROM spaces s WHERE")
      ? tenantActive ? { id: "space-1" } : null
      : sql.includes("SELECT * FROM assistant_communication_identities")
        ? { id: "aci-test", tenant_id: TENANT, space_id: "space-1", project_id: null, scope_key: "user:user-1", owner_user_id: "user-1", email_address: null, address_hash: null, email_provider: "none", email_status: "pending", status: "active", autonomy_json: "{}" }
        : sql.includes("SELECT status, config_json FROM spaces") || sql.includes("SELECT status, config_json FROM spaces WHERE")
          ? { status: "active", config_json: configJson }
          : null,
      run: async () => ({ meta: { changes: 1 } }),
      all: async () => ({ results: [] }),
    }) }) },
    SPACES_WORKER: { fetch: async () => { sessionChecks++; return Response.json({ id: "session-1" }); } },
    // AgentPort identity provisioning (communications/core.ts ensureAgentPortAssistantIdentity):
    // the ticket path needs a bound AgentPort that accepts the assistant identity.
    AGENTPORT_WORKER: { fetch: async () => Response.json({ id: "agent" }, { status: 201 }) },
  } as unknown as AgentsEnv;
  const response = await app.fetch(new Request("https://agents.naelao.test/spaces/space-1/sessions/session-1/voice-ticket", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-naelao-tenant-id": TENANT,
      "x-naelao-user-id": "user-1",
      "x-naelao-role": role,
      "x-naelao-internal-token": await mintInternalToken(SECRET, TENANT),
    },
    body: JSON.stringify({}),
  }), env as never, execCtx);
  return { response, sessionChecks };
}

describe("owner voice ticket route", () => {
  it("issues a short-lived ticket only after session scope is checked", async () => {
    const { response, sessionChecks } = await requestTicket("{}");
    expect(response.status).toBe(200);
    // The route checks the requested session and the voice/communication helpers recheck its
    // scope before issuing a ticket. Both checks must complete before the ticket is returned.
    expect(sessionChecks).toBeGreaterThanOrEqual(2);
    const body = await response.json() as { agent: string; name: string; ticket: string; expires_at: number; session_id: string };
    expect(body).toMatchObject({ agent: "OWNER_VOICE_AGENT", session_id: "session-1" });
    expect(body.name).toBeTruthy();
    expect(body.ticket).toContain(".");
    expect(body.expires_at).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it("refuses Cloudflare-hosted voice before session access in air-gapped Spaces", async () => {
    const { response, sessionChecks } = await requestTicket('{"compliance":{"airGappedOnly":true}}');
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error_code: "private_voice_unavailable" });
    expect(sessionChecks).toBe(0);
  });

  it("refuses non-owner caller roles", async () => {
    const { response } = await requestTicket("{}", "viewer");
    expect(response.status).toBe(403);
  });

  it("does not issue a voice ticket for a suspended organization even when the Space remains active", async () => {
    const { response, sessionChecks } = await requestTicket("{}", "owner", false);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error_code: "tenant_suspended" });
    expect(sessionChecks).toBe(0);
  });
});

describe("safe dynamic model activation route", () => {
  it("refuses an OpenRouter request for an air-gapped Space before resolving any BYOK credential", async () => {
    let credentialCalls = 0;
    const env = {
      PLATFORM_SECRET: SECRET,
      PLATFORM_DB: { prepare: () => ({ bind: () => ({ first: async () => ({ status: "active", config_json: '{"compliance":{"airGappedOnly":true}}' }) }) }) },
      CREDENTIALS_WORKER: { fetch: async () => { credentialCalls++; return Response.json({}); } },
    } as unknown as AgentsEnv;
    const response = await app.fetch(new Request("https://agents.naelao.test/spaces/space-1/llm-byok/models/activate", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-naelao-tenant-id": TENANT,
        "x-naelao-user-id": "user-1",
        "x-naelao-role": "owner",
        "x-naelao-internal-token": await mintInternalToken(SECRET, TENANT),
      },
      body: JSON.stringify({ model: "openrouter/vendor/model" }),
    }), env as never, execCtx);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error_code: "compliance_violation" });
    expect(credentialCalls).toBe(0);
  });
});
