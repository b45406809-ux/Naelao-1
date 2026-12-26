import { describe, expect, it } from "vitest";
import {
  CANVAS_TABS,
  MAX_CANVAS_TABS,
  defaultLayout,
  hideSlot,
  moveSlot,
  moveTab,
  resetLayout,
  resizeSlot,
  sanitizeLayout,
  shiftSlot,
  toggleTab,
  visibleSlots,
} from "./canvas-layout";

describe("chat canvas layout", () => {
  it("offers the 16 picker tabs in three groups", () => {
    // 14 for a bot's chat, plus Knowledge, which only a Project offers.
    expect(CANVAS_TABS).toHaveLength(16);
    expect(CANVAS_TABS.map((tab) => tab.key)).toContain("knowledge");
    expect(CANVAS_TABS.map((tab) => tab.key)).toContain("apps");
    expect(new Set(CANVAS_TABS.map((tab) => tab.group))).toEqual(new Set(["everyday", "automate", "builders"]));
  });

  it("starts locked with the design's default cards", () => {
    expect(visibleSlots(defaultLayout("bot"))).toEqual([["main"], ["chat"]]);
    expect(visibleSlots(defaultLayout("group"))).toEqual([["chat"], ["board", "members"]]);
    expect(defaultLayout("group").locked).toBe(true);
  });

  it("keeps at most three tabs, dropping the oldest, and removes on a second pick", () => {
    let layout = defaultLayout("bot");
    for (const key of ["files", "tasks", "memory", "inbox"] as const) layout = toggleTab(layout, key);
    expect(layout.added).toEqual(["tasks", "memory", "inbox"]);
    expect(layout.added.length).toBeLessThanOrEqual(MAX_CANVAS_TABS);
    layout = toggleTab(layout, "memory");
    expect(layout.added).toEqual(["tasks", "inbox"]);
    expect(visibleSlots(layout)[0]).toEqual(["main", "tabs"]);
  });

  it("reorders picked tabs", () => {
    let layout = defaultLayout("bot");
    for (const key of ["files", "tasks", "memory"] as const) layout = toggleTab(layout, key);
    expect(moveTab(layout, "memory", "files").added).toEqual(["memory", "files", "tasks"]);
    expect(moveTab(layout, "files", null).added).toEqual(["tasks", "memory", "files"]);
  });

  it("moves cards between columns but never empties one", () => {
    const group = defaultLayout("group");
    const moved = moveSlot(group, "members", 0, "chat");
    expect(moved.columns).toEqual([["members", "chat", "tabs"], ["board"]]);
    expect(moveSlot(defaultLayout("bot"), "chat", 0, null)).toEqual(defaultLayout("bot"));
    expect(shiftSlot(group, "chat", 1).columns).toEqual([["tabs", "chat"], ["board", "members"]]);
  });

  it("never hides the chat, and hiding the tabs row clears its tabs", () => {
    const layout = toggleTab(defaultLayout("bot"), "files");
    expect(hideSlot(layout, "chat")).toBe(layout);
    const hidden = hideSlot(layout, "tabs");
    expect(hidden.added).toEqual([]);
    expect(toggleTab(hidden, "code").hidden).not.toContain("tabs");
  });

  it("trades height between neighbours within limits", () => {
    const layout = resizeSlot(defaultLayout("group"), "board", "members", 0.5);
    expect(layout.grow.board).toBeCloseTo(1.95);
    expect(layout.grow.members).toBeCloseTo(0.5);
    expect(resizeSlot(layout, "board", "members", 5)).toBe(layout);
  });

  it("repairs stored layouts and resets to the default", () => {
    expect(sanitizeLayout("bot", null)).toEqual(defaultLayout("bot"));
    const repaired = sanitizeLayout("group", {
      version: 1,
      locked: false,
      added: ["files", "nope", "files", "code"],
      columns: [["chat", "main"], ["board"]],
      split: 9,
      grow: { board: 100, ghost: 2 },
      hidden: ["chat", "members"],
    });
    expect(repaired.added).toEqual(["files", "code"]);
    expect(repaired.columns).toEqual([["chat", "tabs"], ["board", "members"]]);
    expect(repaired.split).toBe(0.8);
    expect(repaired.grow.board).toBe(6);
    expect(repaired.hidden).toEqual(["members"]);
    expect(resetLayout("group")).toEqual(defaultLayout("group"));
  });
});
