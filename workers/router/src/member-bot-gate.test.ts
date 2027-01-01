import { describe, expect, it, vi } from "vitest";
import { signJwt } from "@naelao/auth";
import { app, type Env } from "./index";

describe("a member's own bot at the front door", () => {
  const secret = "member-bot-gate-test-secret";
  const row = { status: "active", reseller_status: "active", role: "admin", token_version: 0, found: 1 };
  const PLATFORM_DB = { prepare: () => ({ bind: () => ({ first: async () => row, all: async () => ({ results: [row] }) }) }) } as unknown as D1Database;

  async function call(path: string, method = "GET", listed = "s") {
    const passed: string[] = [];
    const worker = (closed: boolean) => ({ fetch: vi.fn(async (request: Request) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith("/closed")) return Response.json({ closed: url.pathname.includes("/members-bot/") && closed });
      passed.push(url.pathname);
      return Response.json({});
    }) });
    const env = { ENVIRONMENT: "test", JWT_SECRET: secret, PLATFORM_SECRET: secret, PLATFORM_DB, MEMBER_BOT_SPACES: listed,
      SPACES_WORKER: worker(true), AGENTS_WORKER: worker(true), KNOWLEDGE_WORKER: worker(true) } as unknown as Env;
    const token = await signJwt({ sub: "admin-1", tid: "t", email: "a@example.test", role: "product_end_user", scopes: [] }, secret);
    const response = await app.request(path, { method, headers: { authorization: `Bearer ${token}` } }, env);
    return { status: response.status, passed: passed.length };
  }

  it("answers as if there were no such bot", async () => {
    for (const path of ["/v1/spaces/s/projects/members-bot/members", "/v1/spaces/s/bots/members-bot/workspace/files", "/v1/spaces/s/threads?project_id=members-bot"]) {
      expect(await call(path), path).toEqual({ status: 404, passed: 0 });
    }
  });

  it("still lets an admin see the bot exists, and leaves other Spaces and bots alone", async () => {
    expect((await call("/v1/spaces/s/projects/members-bot")).passed).toBe(1);
    expect((await call("/v1/spaces/s/projects/other-bot/members")).status).not.toBe(404);
    expect((await call("/v1/spaces/s/projects/members-bot/members", "GET", "another")).status).not.toBe(404);
  });
});
