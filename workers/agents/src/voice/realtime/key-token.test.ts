import { describe, expect, it, vi } from "vitest";
import { verifyCredentialToken } from "../../../../credentials/src/index.js";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkerEntrypoint: class {}, WorkflowEntrypoint: class {} }));
const { realtimeKeyToken } = await import("./agent.js");

describe("the token a live call shows the credentials worker", () => {
  it("is accepted by it (staging refused every call with 403 when it was not)", async () => {
    const ticket = { tenantId: "tenant-a", spaceId: "space-a", userId: "user-a", agentName: `voice-${"a".repeat(64)}`,
      nonce: crypto.randomUUID(), sessionId: "s", role: "owner", callerRole: "owner", expiresAt: 0 };
    const token = await realtimeKeyToken("secret", ticket as never);
    expect(await verifyCredentialToken(token, "secret", "space-a", "tenant-a")).toMatchObject({ ok: true, purpose: "assistant-audio", actorId: "user-a" });
  });
});
