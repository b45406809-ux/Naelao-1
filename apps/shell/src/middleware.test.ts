import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

describe("single-product bot/chat middleware aliases", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    ["scoped", "/p/naelao/bots/bot-1/chats/chat-1"],
    ["root", "/bots/bot-1/chats/chat-1"],
  ])("rewrites the %s chat alias directly to the authorized thread page", async (_kind, pathname) => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG", "naelao");
    vi.resetModules();
    const { middleware } = await import("./middleware");

    const response = middleware(new NextRequest(`https://shell.test${pathname}?panel=canvas`));

    expect(response.headers.get("x-middleware-rewrite")).toBe("https://shell.test/p/naelao/projects/bot-1/threads/chat-1?panel=canvas");
    expect(response.status).toBe(200);
  });

  it.each([
    ["scoped", "/p/naelao/bots/bot-1"],
    ["root", "/bots/bot-1"],
  ])("rewrites the %s bot alias directly to the authorized project page", async (_kind, pathname) => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG", "naelao");
    vi.resetModules();
    const { middleware } = await import("./middleware");

    const response = middleware(new NextRequest(`https://shell.test${pathname}`));

    expect(response.headers.get("x-middleware-rewrite")).toBe("https://shell.test/p/naelao/projects/bot-1");
    expect(response.status).toBe(200);
  });

  it("leaves the Google redirect address outside the single product", async () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG", "naelao");
    vi.resetModules();
    const { middleware } = await import("./middleware");

    const response = middleware(new NextRequest("https://shell.test/auth/google/callback?code=c&state=s"));

    expect(response.headers.get("x-middleware-rewrite")).toBeNull();
    expect(response.headers.get("location")).toBeNull();
  });
});
