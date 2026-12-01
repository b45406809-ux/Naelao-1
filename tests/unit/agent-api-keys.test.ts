import { describe, it, expect } from "vitest";
import { SpaceDO } from "../../workers/spaces/src/do/SpaceDO.js";
import { createDOStorage } from "./helpers/sqlite-do-shim.js";

// §A1.17 Phase O: agent API keys (nak_...) + the per-agent approval-policy fallback chain, both
// implemented entirely inside SpaceDO (mirrors BuilderAccountDO's api_keys pattern — hash+prefix
// persisted, raw key returned once) — and the messages.author_type/author_id attribution that
// lets a thread bubble say "Agent1" instead of every non-user message collapsing into 'assistant'.

function makeSpaceDO(): SpaceDO {
  const ctx = { storage: createDOStorage() };
  return new SpaceDO(ctx as never, { PLATFORM_SECRET: "test-secret" } as never);
}

async function call(doInstance: SpaceDO, path: string, method: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; json: any }> {
  const resp = await doInstance.fetch(
    new Request(`http://space-do${path}`, {
      method,
      headers: { "content-type": "application/json", ...(headers ?? {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
  );
  const json = await resp.json().catch(() => null);
  return { status: resp.status, json };
}

describe("Agent API keys", () => {
  it("mints a key, returns the raw key once, and never re-exposes it in the list", async () => {
    const doInstance = makeSpaceDO();
    const minted = await call(doInstance, "/agents/agent-1/api-keys", "POST");
    expect(minted.status).toBe(201);
    expect(minted.json.key).toMatch(/^nak_/);
    expect(minted.json.agent_id).toBe("agent-1");

    const listed = await call(doInstance, "/agents/agent-1/api-keys", "GET");
    expect(listed.json.data).toHaveLength(1);
    expect(listed.json.data[0].key_prefix).toBe(minted.json.key.slice(0, 11));
    expect(listed.json.data[0].key).toBeUndefined();
  });

  it("verifies a freshly minted key and defaults to always_ask/empty policy", async () => {
    const doInstance = makeSpaceDO();
    const minted = await call(doInstance, "/agents/agent-1/api-keys", "POST");
    const verified = await call(doInstance, "/internal/agent-keys/verify", "POST", { space_id: "space-1", key: minted.json.key });
    expect(verified.json).toEqual({
      valid: true, agent_id: "agent-1", approval_mode: "always_ask", auto_approved_actions: [], ask_before_actions: [],
    });
  });

  it("rejects an unknown or malformed key", async () => {
    const doInstance = makeSpaceDO();
    const bogus = await call(doInstance, "/internal/agent-keys/verify", "POST", { space_id: "space-1", key: "nak_doesnotexist" });
    expect(bogus.json).toEqual({ valid: false });
    const malformed = await call(doInstance, "/internal/agent-keys/verify", "POST", { space_id: "space-1", key: "not-a-key" });
    expect(malformed.json).toEqual({ valid: false });
  });

  it("revoking a key makes it fail verification immediately", async () => {
    const doInstance = makeSpaceDO();
    const minted = await call(doInstance, "/agents/agent-1/api-keys", "POST");
    const revoked = await call(doInstance, `/agents/agent-1/api-keys/${minted.json.id}`, "DELETE");
    expect(revoked.status).toBe(200);
    const verified = await call(doInstance, "/internal/agent-keys/verify", "POST", { space_id: "space-1", key: minted.json.key });
    expect(verified.json).toEqual({ valid: false });
  });

  it("persists ask_before_actions (keep-if-absent) and rejects invalid values", async () => {
    const doInstance = makeSpaceDO();
    const patch = (body: unknown) => doInstance.fetch(new Request("http://space-do/assistant-policy?space_id=space-1", {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }));
    const first = await patch({ ask_before_actions: ["Bash"] });
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ ask_before_actions: ["Bash"] });
    const kept = await patch({ approval_mode: "yolo" });
    expect(await kept.json()).toMatchObject({ approval_mode: "yolo", ask_before_actions: ["Bash"] });
    expect((await patch({ ask_before_actions: "Bash" })).status).toBe(400);
    expect((await patch({ ask_before_actions: ["x".repeat(129)] })).status).toBe(400);
    expect((await patch({ ask_before_actions: Array(101).fill("a") })).status).toBe(400);
    const inherited = await call(doInstance, "/agents/agent-1/policy?space_id=space-1", "GET");
    expect(inherited.json.ask_before_actions).toEqual(["Bash"]);
    await call(doInstance, "/agents/agent-1/policy?space_id=space-1", "PATCH", { ask_before_actions: ["Write"] });
    expect((await call(doInstance, "/agents/agent-1/policy?space_id=space-1", "GET")).json.ask_before_actions).toEqual(["Write"]);
    const bad = await call(doInstance, "/agents/agent-1/policy?space_id=space-1", "PATCH", { ask_before_actions: [1] });
    expect(bad.status).toBe(400);
  });

  it("keeps keys scoped per agentId — agent-2's list never shows agent-1's key", async () => {
    const doInstance = makeSpaceDO();
    await call(doInstance, "/agents/agent-1/api-keys", "POST");
    const agent2List = await call(doInstance, "/agents/agent-2/api-keys", "GET");
    expect(agent2List.json.data).toHaveLength(0);
  });

  it("falls back to the space-wide assistant_policy when no per-agent override exists", async () => {
    const doInstance = makeSpaceDO();
    await call(doInstance, "/assistant-policy", "PATCH", { approval_mode: "yolo", auto_approved_actions: ["POST:projects"] }, undefined);
    // assistant-policy PATCH reads space_id from the query string, not the body
    await doInstance.fetch(new Request("http://space-do/assistant-policy?space_id=space-1", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ approval_mode: "yolo", auto_approved_actions: ["POST:projects"] }),
    }));
    const policy = await call(doInstance, "/agents/agent-1/policy?space_id=space-1", "GET");
    expect(policy.json).toMatchObject({ space_id: "space-1", agent_id: "agent-1", approval_mode: "yolo", auto_approved_actions: ["POST:projects"] });
    expect(policy.json.updated_at).toBeTruthy();
  });

  it("a per-agent override takes precedence over the space-wide assistant_policy", async () => {
    const doInstance = makeSpaceDO();
    await doInstance.fetch(new Request("http://space-do/assistant-policy?space_id=space-1", {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ approval_mode: "yolo" }),
    }));
    await call(doInstance, "/agents/agent-1/policy?space_id=space-1", "PATCH", { approval_mode: "always_ask", auto_approved_actions: ["GET:threads"] });
    const policy = await call(doInstance, "/agents/agent-1/policy?space_id=space-1", "GET");
    expect(policy.json).toMatchObject({ space_id: "space-1", agent_id: "agent-1", approval_mode: "always_ask", auto_approved_actions: ["GET:threads"] });
    expect(policy.json.updated_at).toBeTruthy();

    // A DIFFERENT agent in the same space is unaffected by agent-1's override.
    const other = await call(doInstance, "/agents/agent-2/policy?space_id=space-1", "GET");
    expect(other.json.approval_mode).toBe("yolo");
  });

  it("verify folds the resolved per-agent policy into the same round trip", async () => {
    const doInstance = makeSpaceDO();
    const minted = await call(doInstance, "/agents/agent-1/api-keys", "POST");
    await call(doInstance, "/agents/agent-1/policy?space_id=space-1", "PATCH", { approval_mode: "yolo" });
    const verified = await call(doInstance, "/internal/agent-keys/verify", "POST", { space_id: "space-1", key: minted.json.key });
    expect(verified.json.approval_mode).toBe("yolo");
  });
});

describe("Message attribution (author_type/author_id)", () => {
  async function makeSessionDO(): Promise<{ doInstance: SpaceDO; sessionId: string }> {
    const doInstance = makeSpaceDO();
    const created = await call(doInstance, "/sessions", "POST", { space_id: "space-1", tenant_id: "tenant-1" });
    return { doInstance, sessionId: created.json.id };
  }

  it("rejects a caller-provided agent role instead of allowing agent impersonation", async () => {
    const { doInstance, sessionId } = await makeSessionDO();
    const posted = await call(doInstance, `/sessions/${sessionId}/messages`, "POST",
      { role: "assistant", content: "Done." },
      { "x-naelao-role": "agent", "x-naelao-user-id": "agent-1" }
    );
    expect(posted.status).toBe(403);
    expect(posted.json).toMatchObject({ error_code: "message_author_fields_internal_only" });
  });

  it("rejects a caller-provided Space Assistant identity", async () => {
    const { doInstance, sessionId } = await makeSessionDO();
    const posted = await call(doInstance, `/sessions/${sessionId}/messages`, "POST",
      { role: "assistant", content: "Hi." },
      { "x-naelao-role": "agent", "x-naelao-user-id": "naelao-agent" }
    );
    expect(posted.status).toBe(403);
    expect(posted.json).toMatchObject({ error_code: "message_author_fields_internal_only" });
  });

  it("a trusted internal write-back (no x-naelao-role header) uses body.agent_id", async () => {
    const { doInstance, sessionId } = await makeSessionDO();
    const posted = await call(doInstance, `/sessions/${sessionId}/messages`, "POST",
      { role: "assistant", content: "Final answer.", agent_id: "agent-7" }
    );
    expect(posted.json.author_type).toBe("agent");
    expect(posted.json.author_id).toBe("agent-7");
  });

  it("an ordinary end-user message is attributed author_type 'user' with their own id", async () => {
    const { doInstance, sessionId } = await makeSessionDO();
    const posted = await call(doInstance, `/sessions/${sessionId}/messages`, "POST",
      { role: "user", content: "Hello" },
      { "x-naelao-user-id": "end-user-42" }
    );
    expect(posted.json.author_type).toBe("user");
    expect(posted.json.author_id).toBe("end-user-42");
  });

  it("GET messages includes author_type/author_id for every stored message", async () => {
    const { doInstance, sessionId } = await makeSessionDO();
    await call(doInstance, `/sessions/${sessionId}/messages`, "POST", { role: "user", content: "hi" }, { "x-naelao-user-id": "u1" });
    const list = await call(doInstance, `/sessions/${sessionId}/messages`, "GET");
    expect(list.json.data[0].author_type).toBe("user");
    expect(list.json.data[0].author_id).toBe("u1");
  });
});
