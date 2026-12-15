import { describe, expect, it, vi } from "vitest";
import { app, PRODUCT_END_USER_PATH_PATTERNS, type Env } from "./index";

describe("Product session routing for Bot avatar changes", () => {
  it("forwards the exact avatar path with verified end-user identity instead of parsing nps_ as a JWT", async () => {
    const forwarded: Request[] = [];
    const spaces = {
      fetch: vi.fn(async (request: Request) => {
        const path = new URL(request.url).pathname;
        if (path === "/internal/product-sessions/verify") {
          const body = await request.json() as { productId: string; endUserId: string; sessionToken: string };
          expect(body).toEqual({ productId: "product-1", endUserId: "owner-1", sessionToken: "nps_session" });
          return Response.json({ valid: true, tenant_id: "tenant-1" });
        }
        forwarded.push(request);
        return Response.json({ project_id: "bot-1", avatar_key: "origami-drop:pebble:violet" });
      }),
    };
    const db = {
      prepare(sql: string) {
        return { bind() { return { async first() {
          if (sql.includes("SELECT id FROM products WHERE id = ? AND status = 'active'")) return { id: "product-1" };
          if (sql.includes("SELECT erasure_started_at FROM product_end_users")) return { erasure_started_at: null };
          if (sql.includes("SELECT status FROM orgs WHERE id = ?")) return { status: "active" };
          return null;
        } }; } };
      },
    } as unknown as D1Database;
    const env = {
      ENVIRONMENT: "test",
      JWT_SECRET: "jwt",
      PLATFORM_SECRET: "secret",
      PLATFORM_DB: db,
      SPACES_WORKER: spaces,
    } as unknown as Env;
    const response = await app.request("/v1/spaces/product-1/projects/bot-1/avatar", {
      method: "PUT",
      headers: {
        authorization: "Bearer nps_session",
        "x-naelao-end-user-id": "owner-1",
        "content-type": "application/json",
      },
      body: JSON.stringify({ avatar_key: "origami-drop:pebble:violet" }),
    }, env);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ project_id: "bot-1", avatar_key: "origami-drop:pebble:violet" });
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0]?.method).toBe("PUT");
    expect(new URL(forwarded[0]!.url).pathname).toBe("/spaces/product-1/projects/bot-1/avatar");
    expect(forwarded[0]?.headers.get("x-naelao-tenant-id")).toBe("tenant-1");
    expect(forwarded[0]?.headers.get("x-naelao-user-id")).toBe("owner-1");
    expect(forwarded[0]?.headers.get("x-naelao-role")).toBe("product_end_user");
    expect(forwarded[0]?.headers.get("x-naelao-internal-token")).toBeTruthy();
    expect(spaces.fetch).toHaveBeenCalledTimes(2);
  });

  it("admits only the exact avatar leaf, leaving unrelated project subroutes outside the allowlist", () => {
    const matches = (path: string) => PRODUCT_END_USER_PATH_PATTERNS.some((pattern) => pattern.test(path));
    expect(matches("/spaces/s/projects/bot/avatar")).toBe(true);
    for (const path of [
      "/spaces/s/projects/bot/avatar/other",
      "/spaces/s/projects/bot/credentials",
      "/spaces/s/projects/bot/unknown",
    ]) expect(matches(path)).toBe(false);
  });
});
