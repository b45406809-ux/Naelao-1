import { describe, expect, it, vi } from "vitest";
import { notifyBotListChanged, subscribeToBotListChanges } from "./bot-list-events";

describe("sidebar Bot mutations", () => {
  it("notifies only the active viewer and Space and unsubscribes on switch", () => {
    vi.stubGlobal("window", new EventTarget());
    try {
      const handler = vi.fn();
      const remove = subscribeToBotListChanges("space-a", "viewer-a", handler);
      notifyBotListChanged({ spaceId: "space-b", viewerId: "viewer-a" });
      notifyBotListChanged({ spaceId: "space-a", viewerId: "viewer-b" });
      const avatar = { botId: "bot-a", key: "origami-drop:cloud:teal" };
      notifyBotListChanged({ spaceId: "space-a", viewerId: "viewer-a", avatar });
      expect(handler).toHaveBeenCalledExactlyOnceWith({ spaceId: "space-a", viewerId: "viewer-a", avatar });
      remove();
      notifyBotListChanged({ spaceId: "space-a", viewerId: "viewer-a" });
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
