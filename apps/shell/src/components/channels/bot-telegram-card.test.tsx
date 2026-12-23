import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BotTelegramView } from "./BotTelegramCard";

const base = { token: "", busy: false, error: null, onTokenChange: () => undefined, onAction: () => undefined };

describe("a bot's own Telegram card", () => {
  it("asks for a token until one is connected", () => {
    const html = renderToStaticMarkup(<BotTelegramView {...base} state={{ connected: false }} />);
    expect(html).toContain('type="password"');
    expect(html).toMatch(/<button type="submit"[^>]*disabled=""/);
  });

  it("offers the one-time link and disconnect once connected", () => {
    const html = renderToStaticMarkup(<BotTelegramView {...base} state={{ connected: true, username: "my_bot", linked_chats: 0, link_url: "https://t.me/my_bot?start=link_1" }} />);
    expect(html).toContain('href="https://t.me/my_bot?start=link_1"');
    expect(html).toContain("no chat linked yet");
    expect(html).toContain("Disconnect");
  });
});
