import { describe, expect, it } from "vitest";
import type { ChannelLink } from "@/lib/api";
import { chatCode, fileAccess, ownLink, siteList, statusOf, telegramReason } from "./catalogue";

const link = (channel: string, enabled: number, project_id: string | null = null): ChannelLink => ({ channel, enabled, project_id, created_at: "" });
const facts = (links: ChannelLink[], botId?: string) => ({ links, botId, botName: (id: string) => id === "b1" ? "Iva" : undefined });

describe("status of a channel", () => {
  it("tells on, turned off and not connected apart", () => {
    expect(statusOf("telegram", facts([link("telegram", 1)]))).toEqual({ on: true, text: "On" });
    expect(statusOf("telegram", facts([link("telegram", 0)]))).toEqual({ on: false, text: "Turned off" });
    expect(statusOf("telegram", facts([]))).toEqual({ on: false, text: "Not connected" });
  });
  it("names the bot that has it, but only in the Space view", () => {
    expect(statusOf("slack", facts([link("slack", 1, "b1")])).text).toBe("On for Iva");
    expect(statusOf("slack", facts([link("slack", 1, "b1")], "b2")).text).toBe("Not connected");
    expect(ownLink([link("slack", 1, "b1")], "slack", "b1")).toBeDefined();
  });
  it("knows a phone that is not working from one that is gone", () => {
    expect(statusOf("phone", { ...facts([]), phone: { number: "+1", status: "failed" } }).text).toBe("Needs a look");
    expect(statusOf("phone", { ...facts([]), phone: { number: "+1", status: "released" } }).text).toBe("Not connected");
  });
});
it("turns the Telegram codes into words", () => {
  expect(telegramReason(new Error("telegram_bot_token_rejected"))).toMatch(/didn't accept/);
  expect(telegramReason(new Error("boom"))).toMatch(/Try again/);
});
it("reads website addresses and writes the code to paste", () => {
  expect(siteList("brightline.example\n https://a.example, brightline.example")).toEqual(["https://brightline.example", "https://a.example"]);
  expect(chatCode("w1", "https://app", "https://api")).toContain('widget-id="w1" api-url="https://api"');
});
it("spots file access in a package", () => {
  expect([...fileAccess('{"bundle":{"primitives":[{"kind":"channel","attachmentAccess":{"mode":"read_image"}},{"kind":"canvas","attachmentAccess":{"mode":"read_text"}}]}}')]).toEqual(["read_image"]);
  expect(fileAccess("{").size).toBe(0);
});
