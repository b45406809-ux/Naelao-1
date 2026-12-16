import { describe, expect, it, vi } from "vitest";
import worker, { type Env } from "./index.js";
import { mintInternalToken } from "@naelao/http";

// Spec D11.8.13: a member must not see another member's personal connector aliases.
const rows = [
  { id: "a1", alias: "gmail", scope: "business", project_id: null, user_id: "", server_id: "s1", granted_scopes_json: "[]", updated_at: "x", agentport_status: null, agentport_owner_link_id: null, agentport_owner_link_status: null, agentport_tool_actions_json: null },
  { id: "a2", alias: "gmail", scope: "user", project_id: null, user_id: "alice", server_id: "s1", granted_scopes_json: "[]", updated_at: "x", agentport_status: null, agentport_owner_link_id: null, agentport_owner_link_status: null, agentport_tool_actions_json: null },
  { id: "a3", alias: "gmail", scope: "user", project_id: null, user_id: "bob", server_id: "s1", granted_scopes_json: "[]", updated_at: "x", agentport_status: null, agentport_owner_link_id: null, agentport_owner_link_status: null, agentport_tool_actions_json: null },
];

function env(): Env {
  const db = {
    prepare: vi.fn(() => ({
      bind: vi.fn(() => ({ all: vi.fn(async () => ({ results: rows })), first: vi.fn(async () => null), run: vi.fn(async () => ({ success: true })) })),
    })),
  } as unknown as D1Database;
  return { ENVIRONMENT: "test", PLATFORM_SECRET: "secret", PLATFORM_DB: db };
}

async function list(userId: string | null) {
  const response = await worker.fetch!(new Request("https://mcp/v1/spaces/space-a/connector-aliases", {
    headers: {
      "x-naelao-tenant-id": "tenant-a",
      "x-naelao-internal-token": await mintInternalToken("secret", "tenant-a"),
      ...(userId ? { "x-naelao-user-id": userId } : {}),
    },
  }), env(), {} as ExecutionContext);
  return (await response.json() as { data: Array<{ id: string }> }).data.map((row) => row.id);
}

describe("connector alias list visibility (D11.8.13)", () => {
  it("returns business aliases and only the caller's own personal aliases", async () => {
    expect(await list("alice")).toEqual(["a1", "a2"]);
    expect(await list("bob")).toEqual(["a1", "a3"]);
  });

  it("hides every personal alias from a call with no user", async () => {
    expect(await list(null)).toEqual(["a1"]);
  });
});
