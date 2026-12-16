import { describe, expect, it, vi } from "vitest";
import worker, { generateCredentialToken, type CredentialsEnv } from "./index.js";

// Spec D11.8.3: a credential row with an allowed_hosts list must not return plaintext to a caller
// whose declared destination is outside that list. The check runs before decryption.
function env(allowedHostsJson: string | null): CredentialsEnv & { decryptProbe: ReturnType<typeof vi.fn> } {
  const row = {
    id: "cred-1",
    name: "stripe",
    scope: "space",
    user_id: null,
    project_id: null,
    space_id: "s",
    tenant_id: "tenant",
    is_override: 0,
    shared_with_user_ids: null,
    encrypted_value: "not-a-real-envelope",
    iv: "00",
    key_version: "v1",
    description: null,
    created_by: "owner",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    allowed_hosts_json: allowedHostsJson,
  };
  const decryptProbe = vi.fn();
  return {
    ENVIRONMENT: "test",
    PLATFORM_SECRET: "secret",
    CREDENTIAL_ENCRYPTION_KEY: `v1:${"11".repeat(32)}`,
    ANALYTICS: { writeDataPoint: decryptProbe } as unknown as AnalyticsEngineDataset,
    decryptProbe,
    PLATFORM_DB: {
      prepare: vi.fn((sql: string) => ({
        bind: vi.fn(() => ({
          first: vi.fn(async () => {
            if (/FROM\s+space_credentials/i.test(sql)) return row;
            if (/FROM\s+orgs|JOIN orgs/i.test(sql)) return { id: "s" };
            return { id: "s", active: 1, config_json: "{}" };
          }),
          all: vi.fn(async () => ({ results: [] })),
          run: vi.fn(async () => ({ success: true, meta: { changes: 0 } })),
        })),
      })),
    } as unknown as D1Database,
  };
}

async function plaintext(runtime: CredentialsEnv, body: Record<string, unknown>) {
  return worker.fetch!(new Request("https://credentials/v1/internal/spaces/s/credentials/stripe/plaintext", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-naelao-tenant-id": "tenant",
      "x-naelao-credential-token": await generateCredentialToken("secret", "s", "agent", undefined, "tenant"),
    },
    body: JSON.stringify(body),
  }), runtime, {} as ExecutionContext);
}

describe("credential plaintext host binding (D11.8.3)", () => {
  it("denies plaintext when the declared destination is not on the credential's host list", async () => {
    const runtime = env(JSON.stringify(["api.good.example.test"]));
    const response = await plaintext(runtime, { target_url: "https://evil.example/collect" });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error_code: "credential_host_denied" });
    expect(runtime.decryptProbe).not.toHaveBeenCalled();
  });

  it("fails closed when the credential has a host list and the caller names no destination", async () => {
    const runtime = env(JSON.stringify(["api.good.example.test"]));
    const response = await plaintext(runtime, {});
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error_code: "credential_host_denied" });
    expect(runtime.decryptProbe).not.toHaveBeenCalled();
  });

  it("does not deny a listed destination on the host check", async () => {
    const runtime = env(JSON.stringify(["api.good.example.test"]));
    const response = await plaintext(runtime, { target_url: "https://api.good.example.test/v1" });
    expect(response.status).not.toBe(403);
  });

  it("keeps legacy rows with no host list unrestricted", async () => {
    const runtime = env(null);
    const response = await plaintext(runtime, { target_url: "https://anywhere.example/" });
    expect(response.status).not.toBe(403);
  });
});
