import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { generateCredentialToken, type CredentialsEnv } from "./index.js";

/** A new Space grants no outbound hosts. Naelao's own audio adapter must still reach its provider. */
const context = { actorId: "u", runId: "voice-1", traceId: "a".repeat(32), spanId: "b".repeat(16) };
const env = () => ({
  PLATFORM_SECRET: "secret", CREDENTIAL_ENCRYPTION_KEY: `v1:${"a".repeat(64)}`,
  PLATFORM_DB: { prepare: (sql: string) => ({ bind: () => ({
    first: async () => sql.includes("config_json") ? { config_json: "{}" } : sql.includes("FROM spaces") ? { id: "s", tenant_id: "tenant", status: "active" } : null,
    all: async () => ({ results: [] }), run: async () => ({ meta: { changes: 0 } }),
  }) }) },
}) as unknown as CredentialsEnv;

async function send(url: string, purpose?: "assistant-audio", credentialName = "llm_byok_openrouter") {
  const token = await generateCredentialToken("secret", "s", "agent", undefined, "tenant", { ...context, ...(purpose ? { purpose } : {}) });
  const response = await worker.fetch!(new Request("https://credentials/v1/internal/spaces/s/outbound", {
    method: "POST", headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant", "x-naelao-credential-token": token },
    body: JSON.stringify({ url, method: "POST", credentialName, idempotencyKey: "k", body: { model: "m" } }),
  }) as never, env(), {} as ExecutionContext);
  return (await response.json<{ error_code?: string; error?: unknown }>());
}

describe("host audio adapter egress", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("reaches the audio provider without a Space grant, and nothing else does", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ Answer: [{ type: 1, data: "104.18.2.115" }] })));
    const transcriptions = "https://openrouter.ai/api/v1/audio/transcriptions";
    // Past the Space policy: the next refusal is the credential that this fake vault does not hold.
    expect(JSON.stringify(await send(transcriptions, "assistant-audio"))).not.toContain("egress_");
    expect(await send(transcriptions)).toMatchObject({ error_code: "egress_model_api_requires_host" });
    expect(await send("https://example.com/upload", "assistant-audio", "service_key")).toMatchObject({ error_code: "egress_host_not_granted" });
  });
});
