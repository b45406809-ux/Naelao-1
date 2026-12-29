import { describe, it, expect } from "vitest";
import { CHANNELS, channelName } from "../../apps/shell/src/ui/panels/reach/channels/catalogue";

// D12.8.13: one catalogue names every way to reach a bot; the Channels tab and the rest of the app read it.
describe("D12.8.13 channel catalog", () => {
  it("lists every channel once, telegram first", () => {
    const ids = CHANNELS.map((item) => item.id);
    expect(ids[0]).toBe("telegram");
    expect([...ids].sort()).toEqual(["discord", "email", "phone", "slack", "telegram", "voice", "website", "whatsapp"]);
  });
  it("every channel has a name people recognise", () => {
    for (const item of CHANNELS) { expect(item.name.trim().length, item.id).toBeGreaterThan(0); expect(channelName(item.id)).toBe(item.name); }
  });
});
