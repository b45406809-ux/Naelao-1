import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";
import { CHANNELS } from "../../apps/shell/src/components/channels/channel-catalog";

// D12.8.13 (first slice): the channel catalog moves out of ChannelConnect.tsx into components/channels/ so
// per-channel code has one data source. ChannelConnect.tsx re-exports CHANNELS for existing importers
// (AssistantSidePanels.tsx). The per-channel component split and Playwright tests remain open.
// Filed under d22-* because tests/unit is the only allowed test path for this lane.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const COMPONENTS = join(ROOT, "apps/shell/src/components");

describe("D12.8.13 channel catalog", () => {
  it("lists the five channels in the owner-facing order, telegram first", () => {
    expect(CHANNELS.map((channel) => channel.id)).toEqual(["telegram", "slack", "discord", "whatsapp", "email"]);
  });

  it("every channel has a name, pitch, secret label and where-to-find copy", () => {
    for (const channel of CHANNELS) {
      expect(channel.name.trim().length, channel.id).toBeGreaterThan(0);
      expect(channel.pitch.trim().length, channel.id).toBeGreaterThan(0);
      expect(channel.secretLabel.trim().length, channel.id).toBeGreaterThan(0);
      expect(channel.where.trim().length, channel.id).toBeGreaterThan(0);
    }
  });

  it("email is the only channel without Naelao-hosted pairing", () => {
    expect(CHANNELS.filter((channel) => !channel.pairable).map((channel) => channel.id)).toEqual(["email"]);
  });

  it("ChannelConnect.tsx re-exports the catalog instead of redefining it", () => {
    const source = readFileSync(join(COMPONENTS, "ChannelConnect.tsx"), "utf8");
    expect(existsSync(join(COMPONENTS, "channels", "channel-catalog.ts"))).toBe(true);
    expect(source).toMatch(/from "\.\/channels\/channel-catalog";/);
    expect(source).toMatch(/export \{ CHANNELS \};/);
    expect(source).not.toMatch(/export const CHANNELS/);
  });
});
