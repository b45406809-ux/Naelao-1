import { describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { applyMigrations, type SqlStorage } from "@naelao/db";
import { createDOStorage } from "../../../tests/unit/helpers/sqlite-do-shim.js";
import { SpaceDO, SPACE_DO_MIGRATIONS } from "./do/SpaceDO.js";
import worker from "./index.js";

const secret = "group-workspace-authority-route-test";
const tenantId = "tenant-authority-test";
const spaceId = "space-authority-test";
const sessionId = "session-authority-test";

function harness(response: Response) {
  const forwarded: Request[] = [];
  const stub = { fetch: vi.fn(async (request: Request) => {
    forwarded.push(request);
    return response;
  }) };
  const namespace = {
    idFromName: vi.fn(() => "space-do-test"),
    get: vi.fn(() => stub),
  };
  return { forwarded, stub, namespace, env: {
    PLATFORM_SECRET: secret,
    SPACE_DO: namespace,
  } as never };
}

function integratedHarness() {
  const storage = createDOStorage();
  applyMigrations(storage as unknown as { sql: SqlStorage; transactionSync<T>(closure: () => T): T }, SPACE_DO_MIGRATIONS);
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: secret } as never);
  const forwarded: Request[] = [];
  const stub = { fetch: vi.fn(async (request: Request) => {
    forwarded.push(request);
    return space.fetch(request);
  }) };
  const namespace = {
    idFromName: vi.fn(() => "space-do-integration-test"),
    get: vi.fn(() => stub),
  };
  return { storage, forwarded, stub, namespace, env: {
    PLATFORM_SECRET: secret,
    SPACE_DO: namespace,
  } as never };
}

async function postAuthority(env: unknown, requestId = "authority-test-request", actorUserId = "owner-test") {
  const token = await mintInternalToken(secret, tenantId);
  return worker.fetch(new Request(
    `https://spaces.test/internal/spaces/${spaceId}/sessions/${sessionId}/group-workspace-authority`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-naelao-tenant-id": tenantId,
        "x-naelao-internal-token": token,
        "x-request-id": requestId,
      },
      body: JSON.stringify({ actor_user_id: actorUserId, bot_id: "bot-test" }),
    }
  ), env as never, {} as ExecutionContext);
}

describe("internal group-workspace-authority route forwarding", () => {
  it("forwards the exact POST path and propagates the SpaceDO match marker", async () => {
    const downstream = Response.json({ data: { is_group: false } }, {
      headers: { "x-naelao-authority-do-route": "matched" },
    });
    const setup = harness(downstream);

    const response = await postAuthority(setup.env);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-naelao-authority-stage")).toBe("space_do_route_matched");
    expect(await response.json()).toEqual({ data: { is_group: false } });
    expect(setup.forwarded).toHaveLength(1);
    expect(setup.forwarded[0].method).toBe("POST");
    expect(new URL(setup.forwarded[0].url).pathname)
      .toBe(`/sessions/${sessionId}/group-workspace-authority`);
    expect(setup.forwarded[0].headers.get("x-request-id")).toBe("authority-test-request");
    expect(await setup.forwarded[0].json()).toEqual({ actor_user_id: "owner-test", bot_id: "bot-test" });
  });

  it("propagates an explicit SpaceDO dispatch miss marker", async () => {
    const setup = harness(Response.json({ error_code: "not_found" }, {
      status: 404,
      headers: { "x-naelao-authority-do-route": "unmatched" },
    }));

    const response = await postAuthority(setup.env, "authority-miss-request");

    expect(response.status).toBe(404);
    expect(response.headers.get("x-naelao-authority-stage")).toBe("space_do_route_unmatched");
    expect(setup.forwarded).toHaveLength(1);
    expect(new URL(setup.forwarded[0].url).pathname)
      .toBe(`/sessions/${sessionId}/group-workspace-authority`);
  });

  it("propagates a sanitized SpaceDO authority path-shape marker", async () => {
    const setup = harness(Response.json({ error_code: "not_found" }, {
      status: 404,
      headers: { "x-naelao-authority-do-route": "path_shape_mismatch" },
    }));

    const response = await postAuthority(setup.env, "authority-shape-mismatch-request");

    expect(response.status).toBe(404);
    expect(response.headers.get("x-naelao-authority-stage")).toBe("space_do_path_shape_mismatch");
  });

  it("uses the exact failing session path for the read-only same-method probe", async () => {
    const forwarded: Request[] = [];
    const stub = { fetch: vi.fn(async (request: Request) => {
      forwarded.push(request);
      return forwarded.length === 1
        ? Response.json({ error_code: "not_found" }, { status: 404 })
        : Response.json({ error_code: "not_found" }, { status: 404, headers: { "x-naelao-authority-do-route": "unmatched" } });
    }) };
    const namespace = { idFromName: vi.fn(() => "space-do-probe-test"), get: vi.fn(() => stub) };
    const env = { PLATFORM_SECRET: secret, SPACE_DO: namespace } as never;

    const response = await postAuthority(env, "authority-runtime-probe-request");

    expect(response.status).toBe(404);
    expect(response.headers.get("x-naelao-authority-stage")).toBe("space_do_authority_post_probe_unmatched");
    expect(forwarded).toHaveLength(2);
    expect(forwarded[0].method).toBe("POST");
    expect(forwarded[1].method).toBe("POST");
    expect(new URL(forwarded[1].url).pathname)
      .toBe(`/sessions/${sessionId}/group-workspace-authority`);
    expect(await forwarded[1].json()).toEqual({ bot_id: "__naelao_authority_runtime_probe__" });
    expect(forwarded[1].headers.get("x-request-id")).toBe("authority-runtime-probe-request");
  });

  it("reports when an unmarked authority 404 is followed by a matching same-method route", async () => {
    const forwarded: Request[] = [];
    const stub = { fetch: vi.fn(async (request: Request) => {
      forwarded.push(request);
      return forwarded.length === 1
        ? Response.json({ error_code: "not_found" }, { status: 404 })
        : Response.json({ error_code: "not_found" }, { status: 404, headers: { "x-naelao-authority-do-route": "matched" } });
    }) };
    const namespace = { idFromName: vi.fn(() => "space-do-post-probe-test"), get: vi.fn(() => stub) };
    const env = { PLATFORM_SECRET: secret, SPACE_DO: namespace } as never;

    const response = await postAuthority(env, "authority-post-probe-request");

    expect(response.status).toBe(404);
    expect(response.headers.get("x-naelao-authority-stage")).toBe("space_do_authority_post_probe_matched");
    expect(forwarded).toHaveLength(2);
    expect(forwarded[1].method).toBe("POST");
    expect(await forwarded[1].json()).toEqual({ bot_id: "__naelao_authority_runtime_probe__" });
  });

  it("preserves the same-session probe's session-owner guard marker", async () => {
    const stub = { fetch: vi.fn()
      .mockResolvedValueOnce(Response.json({ error_code: "not_found" }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ error_code: "not_found" }, {
        status: 404,
        headers: { "x-naelao-authority-do-route": "session_owner_guard" },
      })) };
    const namespace = { idFromName: vi.fn(() => "space-do-owner-guard-probe-test"), get: vi.fn(() => stub) };
    const env = { PLATFORM_SECRET: secret, SPACE_DO: namespace } as never;

    const response = await postAuthority(env, "authority-owner-guard-probe-request");

    expect(response.status).toBe(404);
    expect(response.headers.get("x-naelao-authority-stage")).toBe("space_do_authority_post_probe_session_owner_guard");
    expect(stub.fetch).toHaveBeenCalledTimes(2);
  });

  it("reports an unrecognized probe marker without forwarding its value", async () => {
    const stub = { fetch: vi.fn()
      .mockResolvedValueOnce(Response.json({ error_code: "not_found" }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ error_code: "not_found" }, {
        status: 404,
        headers: { "x-naelao-authority-do-route": "tenant-private-marker" },
      })) };
    const namespace = { idFromName: vi.fn(() => "space-do-unknown-marker-test"), get: vi.fn(() => stub) };
    const env = { PLATFORM_SECRET: secret, SPACE_DO: namespace } as never;

    const response = await postAuthority(env, "authority-unknown-marker-request");

    expect(response.status).toBe(404);
    expect(response.headers.get("x-naelao-authority-stage")).toBe("space_do_authority_post_probe_marker_unrecognized");
    expect(await response.text()).not.toContain("tenant-private-marker");
  });

  it("classifies a missing same-instance marker probe without exposing arbitrary response data", async () => {
    const forwarded: Request[] = [];
    const stub = { fetch: vi.fn(async (request: Request) => {
      forwarded.push(request);
      return forwarded.length === 1
        ? Response.json({ error_code: "not_found" }, { status: 404 })
        : Response.json({ error_code: "not_found", message: "probe-only detail" }, { status: 404 });
    }) };
    const namespace = { idFromName: vi.fn(() => "space-do-old-runtime-test"), get: vi.fn(() => stub) };
    const env = { PLATFORM_SECRET: secret, SPACE_DO: namespace } as never;

    const response = await postAuthority(env, "authority-old-runtime-probe-request");

    expect(response.status).toBe(404);
    expect(response.headers.get("x-naelao-authority-stage")).toBe("space_do_runtime_marker_probe_missing");
    expect(forwarded).toHaveLength(2);
    expect(await response.text()).not.toContain("probe-only detail");
  });

  it("integrates the Hono route with the real SpaceDO dispatcher for an owner chat", async () => {
    const setup = integratedHarness();
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    try {
      const response = await postAuthority(setup.env, "authority-real-do-request");

      expect(response.status).toBe(200);
      expect(response.headers.get("x-naelao-authority-stage")).toBe("space_do_route_matched");
      expect(await response.json()).toEqual({ data: { is_group: false } });
      expect(setup.forwarded).toHaveLength(1);
      expect(setup.forwarded[0].method).toBe("POST");
      expect(new URL(setup.forwarded[0].url).pathname)
        .toBe(`/sessions/${sessionId}/group-workspace-authority`);
      expect(setup.forwarded[0].headers.get("x-request-id")).toBe("authority-real-do-request");
      const authorityEvents = info.mock.calls.flatMap(([message]) => {
        if (typeof message !== "string") return [];
        try {
          const event = JSON.parse(message) as Record<string, unknown>;
          return typeof event.event === "string" && event.event.startsWith("space_do_group_workspace_authority_") ? [event] : [];
        } catch { return []; }
      });
      expect(authorityEvents).toHaveLength(2);
      expect(authorityEvents[0]).toEqual({ event: "space_do_group_workspace_authority_started", request_id: "authority-real-do-request" });
      expect(authorityEvents[1]).toMatchObject({
        event: "space_do_group_workspace_authority_finished",
        request_id: "authority-real-do-request",
        response_status: 200,
      });
      expect(Object.keys(authorityEvents[1]).sort()).toEqual(["duration_ms", "event", "request_id", "response_status"]);
      expect(authorityEvents[1].duration_ms).toEqual(expect.any(Number));
    } finally {
      info.mockRestore();
    }
  });

  // D-056: owner chats are private tier_4_scratchpad threads. The internal call must carry the
  // verified actor so SpaceDO's private-session guard admits the creator.
  it("resolves a private owner chat for its creator and fails closed, marked, for anyone else", async () => {
    const setup = integratedHarness();
    setup.storage.sql.exec(`INSERT INTO threads(id,space_id,project_id,title,status,thread_kind,thread_tier,created_by,session_id)
      VALUES('owner-chat','${spaceId}','bot-test','Owner chat','active','primary','tier_4_scratchpad','owner-test','${sessionId}')`);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const owner = await postAuthority(setup.env, "authority-private-owner");
      expect(owner.status).toBe(200);
      expect(owner.headers.get("x-naelao-authority-stage")).toBe("space_do_route_matched");
      expect(await owner.json()).toEqual({ data: { is_group: false } });
      expect(setup.forwarded[0].headers.get("x-naelao-user-id")).toBe("owner-test");

      const other = await postAuthority(setup.env, "authority-private-other", "someone-else");
      expect(other.status).toBe(404);
      expect(other.headers.get("x-naelao-authority-stage")).not.toBe("space_do_route_matched");
      expect(setup.forwarded.at(-1)?.headers.get("x-naelao-user-id")).toBe("someone-else");
    } finally {
      info.mockRestore();
    }
  });
});
