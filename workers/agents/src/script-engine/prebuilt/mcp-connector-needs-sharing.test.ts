import { describe, expect, it } from "vitest";
import { mcpConnector } from "./mcp-connector.js";

const list = async (data: unknown[]) => mcpConnector.operations["list_servers"]!({}, {
  env: { tenantId: "t1", spaceId: "s1", agentId: "a1", userId: "u1", platformSecret: "secret",
    mcpHubWorker: { fetch: async () => Response.json({ data }) } },
} as never) as Promise<{ servers: Array<{ name: string }>; needs_sharing?: string[]; note?: string }>;

describe("an app that is private to another person", () => {
  it("is named as needing to be shared rather than left out in silence", async () => {
    const answer = await list([{ id: "1", name: "gmail", usable: false }, { id: "2", name: "notion", usable: true }]);
    expect(answer.servers.map((server) => server.name)).toEqual(["notion"]);
    expect(answer.needs_sharing).toEqual(["gmail"]);
    expect(answer.note).toContain("needs to be shared");
  });
  it("adds nothing when every app can be used", async () => {
    expect(await list([{ id: "2", name: "notion" }])).toEqual({ servers: [{ id: "2", name: "notion" }] });
  });
});
