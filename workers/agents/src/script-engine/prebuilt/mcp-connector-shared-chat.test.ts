import { describe, expect, it } from "vitest";
import { hubHeaders } from "./mcp-connector.js";

const ctx = (env: Record<string, unknown>) => ({ env: { tenantId: "t1", agentId: "a1", userId: "u1", platformSecret: "secret", ...env } }) as never;

describe("connector account in shared vs private chats", () => {
  it("keeps the person's chosen personal account in their private chat", async () => {
    const headers = await hubHeaders(ctx({ connectorAccountMode: { gmail: "personal" } }), "Gmail");
    expect(headers["x-naelao-connector-scope"]).toBe("personal");
  });
  it("forces the shared business account in a group chat", async () => {
    const headers = await hubHeaders(ctx({ sharedChat: true, connectorAccountMode: { gmail: "personal" } }), "Gmail");
    expect(headers["x-naelao-connector-scope"]).toBe("business");
    expect((await hubHeaders(ctx({ sharedChat: true }), undefined))["x-naelao-connector-scope"]).toBe("business");
  });
});
