import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TelegramConnectControls } from "./TelegramConnectControls";
import { SlackConnectButton, SlackRoutingControls } from "./SlackConnectControls";

const noop = () => undefined;
const base = { canManage: true, connectionId: "conn_1", busy: false, loading: false, onConnect: noop, onDisconnect: noop };
const idle = { status: null as never };
const active = { status: { status: "active", account_label: "Acme Telegram", account_id: "tg_1" } as never };

describe("D12.8.13 Telegram connect controls", () => {
  it("asks for a BotFather token and disables Connect until one is pasted", () => {
    const html = renderToStaticMarkup(<TelegramConnectControls {...base} {...idle} provider="telegram" token="" onTokenChange={noop} />);
    expect(html).toContain('type="password"');
    expect(html).toContain('aria-label="Telegram bot token for conn_1"');
    expect(html).toContain("Connect Telegram bot");
    expect(html).toMatch(/<button type="submit"[^>]*disabled=""/);
  });

  it("enables Connect once a token is present", () => {
    const html = renderToStaticMarkup(<TelegramConnectControls {...base} {...idle} provider="telegram" token="123:abc" onTokenChange={noop} />);
    expect(html).not.toMatch(/<button type="submit"[^>]*disabled=""/);
  });

  it("offers Disconnect instead of the form once the bot is connected", () => {
    const html = renderToStaticMarkup(<TelegramConnectControls {...base} {...active} provider="telegram" token="" onTokenChange={noop} />);
    expect(html).toContain("Disconnect Telegram bot");
    expect(html).not.toContain('type="password"');
  });

  it("renders nothing for a non-Telegram provider or without manage rights", () => {
    expect(renderToStaticMarkup(<TelegramConnectControls {...base} {...idle} provider="slack" token="" onTokenChange={noop} />)).toBe("");
    expect(renderToStaticMarkup(<TelegramConnectControls {...base} {...idle} canManage={false} provider="telegram" token="" onTokenChange={noop} />)).toBe("");
  });
});

describe("D12.8.13 Slack connect controls", () => {
  it("shows Connect Slack workspace when no workspace is linked", () => {
    const html = renderToStaticMarkup(<SlackConnectButton {...base} {...idle} provider="slack" />);
    expect(html).toContain("Connect Slack workspace");
    expect(html).not.toContain("Disconnect");
  });

  it("shows Disconnect when the workspace is active", () => {
    const html = renderToStaticMarkup(<SlackConnectButton {...base} {...active} provider="slack" />);
    expect(html).toContain(">Disconnect<");
  });

  it("shows routing only for an active Slack connection", () => {
    const routing = { availableRoutes: [], routingKeys: [], onRoutingKeysChange: noop, onLoadRoutes: noop, onSaveRoutes: noop };
    expect(renderToStaticMarkup(<SlackRoutingControls {...base} {...idle} {...routing} provider="slack" />)).toBe("");
    const html = renderToStaticMarkup(<SlackRoutingControls {...base} {...active} {...routing} provider="slack" />);
    expect(html).toContain("Load Slack conversations");
    expect(html).toContain("Choose where this extension responds.");
  });

  it("lists the loaded conversations in a multi-select labelled with the connection id", () => {
    const html = renderToStaticMarkup(
      <SlackRoutingControls {...base} {...active} provider="slack" availableRoutes={[{ id: "C1", name: "general", private: false }, { id: "C2", name: "ops", private: true }]}
        routingKeys={["C1"]} onRoutingKeysChange={noop} onLoadRoutes={noop} onSaveRoutes={noop} />,
    );
    expect(html).toContain('aria-label="Slack conversation routing for conn_1"');
    expect(html).toContain("ops · private");
    expect(html).toContain("Route 1 conversation");
  });
});
