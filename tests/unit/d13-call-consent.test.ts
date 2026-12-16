// D13.8.8 / D13.M7: AI disclosure is on by default at call start, and no audio reaches STT or
// recording until the caller has consented where the jurisdiction requires it.
import { describe, expect, it } from "vitest";
import {
  AI_DISCLOSURE_TEXT,
  prependCallStartDisclosure,
  resolveCallPolicy,
} from "../../workers/agents/src/voice/call-consent.js";

describe("D13.8.8 AI disclosure and consent policy", () => {
  it("discloses at call start by default", () => {
    const policy = resolveCallPolicy({});
    expect(policy.disclosure).toBe(true);
    expect(AI_DISCLOSURE_TEXT).toBe("You're speaking with an automated assistant.");
  });

  it("allows an owner to switch the disclosure off only explicitly", () => {
    expect(resolveCallPolicy({ aiDisclosure: false }).disclosure).toBe(false);
    expect(resolveCallPolicy({ aiDisclosure: "no" as unknown as boolean }).disclosure).toBe(true);
  });

  it("with consent denied, the call is keypad-only and no audio is forwarded to STT or recorded", () => {
    const policy = resolveCallPolicy({ recordingConsent: "denied" });
    expect(policy.keypadOnly).toBe(true);
    expect(policy.allowSpeechInput).toBe(false);
    expect(policy.allowTranscription).toBe(false);
    expect(policy.allowRecording).toBe(false);
  });

  it("two-party-consent jurisdictions need an affirmative consent before recording or transcription", () => {
    const pending = resolveCallPolicy({ twoPartyConsent: true, recordingConsent: "unknown", recordingRequested: true });
    expect(pending.allowRecording).toBe(false);
    expect(pending.allowTranscription).toBe(false);
    const granted = resolveCallPolicy({ twoPartyConsent: true, recordingConsent: "granted", recordingRequested: true });
    expect(granted.allowRecording).toBe(true);
    expect(granted.allowTranscription).toBe(true);
  });

  it("without a consent requirement, speech input is allowed when the bot enables it", () => {
    const policy = resolveCallPolicy({ allowSpeechInput: true });
    expect(policy.keypadOnly).toBe(false);
    expect(policy.allowSpeechInput).toBe(true);
    expect(policy.allowRecording).toBe(false);
  });

  it("prepends the disclosure as a Say before the first response, escaped for TwiML", () => {
    const policy = resolveCallPolicy({});
    const xml = prependCallStartDisclosure("<Say>Hello</Say>", policy);
    expect(xml.startsWith(`<Say>${AI_DISCLOSURE_TEXT.replace(/'/g, "&apos;")}</Say>`)).toBe(true);
    expect(xml.endsWith("<Say>Hello</Say>")).toBe(true);
  });

  it("leaves the response unchanged when the disclosure is off", () => {
    const policy = resolveCallPolicy({ aiDisclosure: false });
    expect(prependCallStartDisclosure("<Say>Hello</Say>", policy)).toBe("<Say>Hello</Say>");
  });
});
