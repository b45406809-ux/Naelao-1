import { describe, expect, it } from "vitest";
import { pauseNotice } from "./pause-notice";

// D03.M2.3: a paused bot answers nothing; the owner chat says so, a group says the bot is paused, and a
// customer chat gets the away wording.
describe("paused bot notice", () => {
  it("shows nothing while the bot runs", () => {
    expect(pauseNotice({ paused: false, kind: "owner", botName: "Launch" })).toBeNull();
    expect(pauseNotice({ paused: false, kind: "group", botName: "Launch" })).toBeNull();
  });
  it("tells the owner the bot is paused", () => {
    expect(pauseNotice({ paused: true, kind: "owner", botName: "Launch" })).toBe("Launch is paused. It will not answer until you resume it.");
  });
  it("names the bot in a group chat", () => {
    expect(pauseNotice({ paused: true, kind: "group", botName: "Launch" })).toBe("@Launch is paused. It will not reply in this group until it resumes.");
  });
  it("uses the away wording for customer chats", () => {
    expect(pauseNotice({ paused: true, kind: "customer", botName: "Launch" })).toBe("Launch is away right now. Your message is saved and it will reply when it resumes.");
  });
  it("falls back to the owner wording when the chat kind is unknown", () => {
    expect(pauseNotice({ paused: true, kind: null, botName: "Launch" })).toBe("Launch is paused. It will not answer until you resume it.");
  });
});
