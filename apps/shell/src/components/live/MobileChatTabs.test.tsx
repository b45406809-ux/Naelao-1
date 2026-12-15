import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BOT_COLORS } from "@/lib/bot-color";
import { MobileChatTabs, MobilePlanStrip, MobileTabsSheet, mobileTabLabel } from "./MobileChatTabs";

const color = BOT_COLORS[3];
const noop = () => {};

describe("phone chat tabs", () => {
  it("marks the active tab and offers add and colour controls", () => {
    const html = renderToStaticMarkup(
      <MobileChatTabs tabs={[{ key: "chat", label: "Chat" }, { key: "memory", label: "Memory" }]} active="memory" color={color} onSelect={noop} onAdd={noop} />
    );
    expect(html).toMatch(/aria-selected="true"[^>]*data-tab-key="memory"/);
    expect(html).toContain('aria-label="Add a tab"');
    expect(html).toContain('aria-label="Canvas color and lock"');
  });

  it("labels the current plan step and renders nothing without steps", () => {
    expect(renderToStaticMarkup(<MobilePlanStrip steps={[]} color={color} />)).toBe("");
    const html = renderToStaticMarkup(
      <MobilePlanStrip steps={[{ label: "Scan", state: "done" }, { label: "Compare", state: "now" }]} color={color} />
    );
    expect(html).toContain("Compare · now");
    expect(html).toContain('aria-current="step"');
  });

  it("only offers tabs this chat has, and locked keeps open tabs", () => {
    const sheet = (locked: boolean) =>
      renderToStaticMarkup(
        <MobileTabsSheet
          open
          onClose={noop}
          color={color}
          onColor={noop}
          locked={locked}
          onLocked={noop}
          openTabs={[{ key: "memory", label: "Memory" }]}
          available={new Set(["memory", "files"])}
          onToggle={noop}
          onMove={noop}
        />
      );
    const locked = sheet(true);
    expect(locked).toContain("Files");
    expect(locked).not.toContain("Schedules");
    expect(locked).toMatch(/aria-pressed="true" disabled=""/);
    expect(locked).not.toContain("Your tabs");
    const unlocked = sheet(false);
    expect(unlocked).toContain("Your tabs");
    expect(unlocked).toContain('aria-label="Remove Memory tab"');
  });

  it("holds the tab switcher and plan inside the chat options sheet", () => {
    const html = renderToStaticMarkup(
      <MobileTabsSheet open onClose={noop} color={color} onColor={noop} locked onLocked={noop} openTabs={[]} available={new Set()} onToggle={noop} onMove={noop}>
        <MobileChatTabs tabs={[{ key: "chat", label: "Chat" }]} active="chat" color={color} onSelect={noop} />
        <MobilePlanStrip steps={[{ label: "Compare", state: "now" }]} color={color} />
      </MobileTabsSheet>
    );
    expect(html).toContain('aria-label="Chat options"');
    expect(html).toContain('aria-label="Chat tabs"');
    expect(html).toContain("Compare · now");
    expect(html).not.toContain('aria-label="Add a tab"');
  });

  it("keeps sheet actions beside tabs and outside the tablist", () => {
    const html = renderToStaticMarkup(
      <MobileChatTabs
        tabs={[{ key: "chat", label: "Chat" }, { key: "memory", label: "Memory" }]}
        active="chat"
        color={color}
        onSelect={noop}
        action={<button type="button" className="lp-cv-pill">Invite bot</button>}
        onAction={noop}
      />
    );
    const tablistEnd = html.indexOf("</div>", html.indexOf('role="tablist"'));
    const actionStart = html.indexOf('class="lp-mchat-action"');
    expect(actionStart).toBeGreaterThan(tablistEnd);
    expect(html).toContain("Invite bot");
  });

  it("uses the phone names for workspace tabs", () => {
    expect(mobileTabLabel("notifications", "Notifications")).toBe("Inbox");
    expect(mobileTabLabel("canvas:code", "Code Canvas")).toBe("Code Canvas");
  });
});
