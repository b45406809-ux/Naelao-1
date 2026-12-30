import { describe, expect, it } from "vitest";
import { callLine, hasNumber, lineNote, testWords, type Line, type PhoneState } from "./phone-words";

const sha = "a".repeat(64);
const line = (extra: Partial<Line> = {}): Line => ({ id: "l", provider: "twilio", phone_number: "+1", installation_id: "i", handler_sha256: sha, handler_status: "active", status: "active", policy: null, ...extra });
const known = [{ installation_id: "i", name: "Desk", version: "1", handler_sha256: sha }];

describe("a client line", () => {
  it("is ready only when the chosen add-on is the one installed now", () => {
    expect(lineNote(line(), known).ready).toBe(true);
    expect(lineNote(line({ handler_sha256: "b".repeat(64) }), known).ready).toBe(false);
    expect(lineNote(line({ handler_status: null }), known).text).toMatch(/Nobody answers/);
    expect(lineNote(line({ status: "configuring" }), known).text).toMatch(/isn't working/);
  });
});
it("puts a test call into words", () => {
  expect(testWords({ response: { actions: [{ type: "say", text: "Hello" }, { type: "listen", input: "dtmf" }, { type: "hangup" }] } })).toBe("Hello\nListens for key presses.\nHangs up.");
  expect(testWords({})).toBe("It says nothing.");
});
it("never shows an unknown cost as nothing", () => {
  expect(callLine({ state: "ended", started_at: 1, duration_seconds: 61, caller_hint: null, cost_report: { status: "unknown", provider_cost_micros: null, currency: null } })).toBe("1 min, ended, cost not known yet");
});
it("knows a released number is gone", () => {
  expect(hasNumber({ enabled: true, phone: { status: "released" } } as PhoneState)).toBe(false);
});
