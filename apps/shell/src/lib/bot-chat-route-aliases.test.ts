import { describe, expect, it } from "vitest";

describe("canonical Shell bot/chat route aliases", () => {
  it("maps bot detail and chat URLs onto the existing authorized pages", async () => {
    const config = (await import("../../next.config.mjs")).default as {
      rewrites: () => Promise<Array<{ source: string; destination: string }>>;
    };
    const rewrites = await config.rewrites();
    expect(rewrites).toEqual([
      { source: "/p/:slug/bots/:botId", destination: "/p/:slug/projects/:botId" },
      { source: "/p/:slug/bots/:botId/chats/:chatId", destination: "/p/:slug/projects/:botId/threads/:chatId" },
    ]);
  });

  it("leaves the legacy project and thread routes registered for existing bookmarks", async () => {
    const config = (await import("../../next.config.mjs")).default as {
      rewrites: () => Promise<Array<{ source: string; destination: string }>>;
    };
    const rewrites = await config.rewrites();
    expect(rewrites.some((rewrite) => rewrite.source === "/p/:slug/projects/:projectId")).toBe(false);
    expect(rewrites.some((rewrite) => rewrite.source === "/p/:slug/projects/:projectId/threads/:threadId")).toBe(false);
  });
});
