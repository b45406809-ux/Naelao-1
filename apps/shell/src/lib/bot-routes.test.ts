import { describe, expect, it } from "vitest";
import { botChatHref, botHref } from "./bot-routes";

describe("canonical bot routes", () => {
  it("encodes path segments independently", () => {
    expect(botHref("team west", "bot/a")).toBe("/p/team%20west/bots/bot%2Fa");
    expect(botHref("team west", "bot/a", { setup: "knowledge" })).toBe("/p/team%20west/bots/bot%2Fa?setup=knowledge");
    expect(botChatHref("team west", "bot/a", "chat?1")).toBe("/p/team%20west/bots/bot%2Fa/chats/chat%3F1");
  });

  it("preserves useful query state while omitting missing values", () => {
    expect(botChatHref("team", "bot-1", "chat-1", { panel: "crons", q: "what now?", empty: undefined }))
      .toBe("/p/team/bots/bot-1/chats/chat-1?panel=crons&q=what+now%3F");
    expect(botChatHref("team", "bot-1", "chat-1", { missing: null })).toBe("/p/team/bots/bot-1/chats/chat-1");
  });
});
