import { describe, expect, it } from "vitest";
import { decideBotUpdate, isBotOwner } from "./bot-owner-authority.js";

const denied = { allowed: false, error_code: "bot_owner_required" };

describe("decideBotUpdate (D03.M1.3)", () => {
  it("lets the bot owner change any field, even as a plain member", () => {
    expect(decideBotUpdate({ callerRole: "member", isOwner: true, fields: ["name", "instructions", "default_agent_id"] })).toEqual({ allowed: true });
  });

  it("refuses a plain member who does not own the bot", () => {
    expect(decideBotUpdate({ callerRole: "member", isOwner: false, fields: ["name"] })).toEqual(denied);
  });

  it("refuses a viewer who does not own the bot, even for oversight fields", () => {
    expect(decideBotUpdate({ callerRole: "viewer", isOwner: false, fields: ["status"] })).toEqual(denied);
  });

  it("lets a Space admin change only the oversight fields on someone else's bot", () => {
    expect(decideBotUpdate({ callerRole: "admin", isOwner: false, fields: ["status", "max_threads"] })).toEqual({ allowed: true });
    expect(decideBotUpdate({ callerRole: "admin", isOwner: false, fields: ["name"] })).toEqual(denied);
    expect(decideBotUpdate({ callerRole: "admin", isOwner: false, fields: ["status", "instructions"] })).toEqual(denied);
  });

  it("lets a Space owner act as oversight on a bot they do not own", () => {
    expect(decideBotUpdate({ callerRole: "owner", isOwner: false, fields: ["daily_spend_cap_credits"] })).toEqual({ allowed: true });
    expect(decideBotUpdate({ callerRole: "owner", isOwner: false, fields: ["name"] })).toEqual(denied);
  });

  it("refuses everyone once they are no longer a Space member, even the recorded owner", () => {
    expect(decideBotUpdate({ callerRole: null, isOwner: true, fields: ["name"] })).toEqual(denied);
  });

  it("allows an empty body for an admin (a no-op) and refuses it for a plain member", () => {
    expect(decideBotUpdate({ callerRole: "admin", isOwner: false, fields: [] })).toEqual({ allowed: true });
    expect(decideBotUpdate({ callerRole: "member", isOwner: false, fields: [] })).toEqual(denied);
  });
});

describe("isBotOwner", () => {
  it("matches only the recorded owner and never an empty or missing owner", () => {
    expect(isBotOwner("bob", "bob")).toBe(true);
    expect(isBotOwner("bob", "alice")).toBe(false);
    expect(isBotOwner(null, "bob")).toBe(false);
    expect(isBotOwner("", "")).toBe(false);
  });
});
