import { describe, expect, it } from "vitest";
import { MOBILE_TAB_CATALOG } from "../live/MobileChatTabs";
import { sidePanelTabs } from "../AssistantSidePanels";
import { isWorkspaceTab } from "./chat-workspace-tabs";

describe("chat tabs a person can pick", () => {
  it("are all accepted when tapped, Tasks included", () => {
    const offered = [...MOBILE_TAB_CATALOG.flatMap((group) => group.items.map((item) => item.key)), ...sidePanelTabs(true).map((tab) => tab.key)];
    expect(offered).toContain("tasks");
    const sidePanel = new Set<string>(sidePanelTabs(true).map((tab) => tab.key));
    for (const key of offered.filter((item) => sidePanel.has(item))) expect(isWorkspaceTab(key), key).toBe(true);
  });
});
