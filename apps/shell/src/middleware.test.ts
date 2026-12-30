import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

describe("single-product addresses", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each(["/bots/bot-1", "/bots/bot-1/chats/chat-1", "/projects/bot-1/threads/chat-1", "/tickets"])("serves %s from the one product, keeping the query", async (pathname) => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG", "naelao");
    vi.resetModules();
    const { middleware } = await import("./middleware");
    const response = middleware(new NextRequest(`https://shell.test${pathname}?panel=files`));
    expect(response.headers.get("x-middleware-rewrite")).toBe(`https://shell.test/p/naelao${pathname}?panel=files`);
    expect(response.status).toBe(200);
  });

  it("sends the long address to the short one", async () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_PRODUCT_SLUG", "naelao");
    vi.resetModules();
    const { middleware } = await import("./middleware");
    const response = middleware(new NextRequest("https://shell.test/p/naelao/bots/bot-1/chats/chat-1?panel=files"));
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe("https://shell.test/bots/bot-1/chats/chat-1?panel=files");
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
