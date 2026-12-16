import { describe, expect, it } from "vitest";
import {
  BOT_REPLY_HEADER,
  MAX_BOT_REPLIES_PER_THREAD_PER_HOUR,
  botReplyAllowed,
  botReplyHeaders,
  classifyAutoReply,
} from "./loop-guard.js";

type H = Array<{ key: string; value: string }>;
const base = (extra: H = [], from = "customer@example.com"): { headers: H; from: string } => ({
  headers: [{ key: "message-id", value: "<m1@example.com>" }, { key: "subject", value: "Hi" }, ...extra],
  from,
});

describe("classifyAutoReply header matrix", () => {
  const suppressed: Array<[string, { headers: H; from: string }]> = [
    ["Auto-Submitted: auto-replied", base([{ key: "auto-submitted", value: "auto-replied" }])],
    ["Auto-Submitted: auto-generated", base([{ key: "auto-submitted", value: "auto-generated" }])],
    ["Auto-Submitted with comment", base([{ key: "auto-submitted", value: "auto-generated (vacation)" }])],
    ["Precedence: bulk", base([{ key: "precedence", value: "bulk" }])],
    ["Precedence: junk", base([{ key: "precedence", value: "Junk" }])],
    ["Precedence: list", base([{ key: "precedence", value: "list" }])],
    ["Precedence: auto_reply", base([{ key: "precedence", value: "auto_reply" }])],
    ["List-Id present", base([{ key: "list-id", value: "<news.example.com>" }])],
    ["Return-Path null sender", base([{ key: "return-path", value: "<>" }])],
    ["From is empty (null sender)", base([], "")],
    ["From mailer-daemon", base([], "MAILER-DAEMON@example.com")],
    ["From postmaster", base([], "postmaster@example.com")],
  ];
  for (const [name, input] of suppressed) {
    it(`suppresses auto reply for ${name}`, () => {
      const verdict = classifyAutoReply(input);
      expect(verdict.autoReply).toBe(true);
      expect(verdict.reason).toBeTruthy();
    });
  }

  const allowed: Array<[string, { headers: H; from: string }]> = [
    ["no Auto-Submitted headers", base()],
    ["Auto-Submitted: no", base([{ key: "auto-submitted", value: "no" }])],
    ["Auto-Submitted: NO with spaces", base([{ key: "auto-submitted", value: "  No  " }])],
    ["Precedence: first-class human", base([{ key: "precedence", value: "first-class" }])],
    ["normal sender with display name", base([], "jane@customer.example")],
  ];
  for (const [name, input] of allowed) {
    it(`does not suppress ${name}`, () => {
      expect(classifyAutoReply(input).autoReply).toBe(false);
    });
  }

  it("matches header names case-insensitively", () => {
    expect(classifyAutoReply(base([{ key: "AUTO-SUBMITTED", value: "auto-replied" }])).autoReply).toBe(true);
    expect(classifyAutoReply(base([{ key: "Precedence", value: "BULK" }])).autoReply).toBe(true);
  });

  it("treats a bot reply's own marker as an auto reply so bot-to-bot loops stop", () => {
    expect(classifyAutoReply(base([{ key: "auto-submitted", value: BOT_REPLY_HEADER }])).autoReply).toBe(true);
  });
});

describe("bot reply headers and budget", () => {
  it("marks bot replies Auto-Submitted: auto-replied", () => {
    expect(botReplyHeaders()).toEqual({ "Auto-Submitted": "auto-replied" });
  });

  it("allows at most 3 bot replies per thread per hour", () => {
    expect(MAX_BOT_REPLIES_PER_THREAD_PER_HOUR).toBe(3);
    expect(botReplyAllowed(0)).toBe(true);
    expect(botReplyAllowed(2)).toBe(true);
    expect(botReplyAllowed(3)).toBe(false);
    expect(botReplyAllowed(10)).toBe(false);
  });
});
