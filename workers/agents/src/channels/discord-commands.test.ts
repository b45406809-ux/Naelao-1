// D12.M1.1: slash commands become messages, and replies go back to the same channel.
import { describe, expect, it } from "vitest";
import { getAdapter } from "../launchpad/channels.js";

describe("Discord inbound", () => {
  const discord = getAdapter("discord")!;
  it("turns a slash command into a message addressed to its channel", () => {
    expect(discord.normalizeInbound({ type: 2, id: "i1", channel_id: "c9", member: { user: { id: "u1" } }, data: { name: "ask", options: [{ value: "hello there" }] } }))
      .toMatchObject({ channel_user_id: "u1", recipient_id: "c9", text: "hello there", external_id: "i1" });
    expect(discord.normalizeInbound({ type: 2, id: "i2", channel_id: "c9", user: { id: "u1" }, data: { name: "help" } })).toMatchObject({ text: "/help" });
  });
  it("replies to the channel of an ordinary message too, and ignores bots", () => {
    expect(discord.normalizeInbound({ id: "m1", channel_id: "c9", content: "hi", author: { id: "u1" } })).toMatchObject({ recipient_id: "c9" });
    expect(discord.normalizeInbound({ id: "m2", channel_id: "c9", content: "hi", author: { id: "b", bot: true } })).toBeNull();
  });
});
