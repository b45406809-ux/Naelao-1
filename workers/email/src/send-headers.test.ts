import { describe, expect, it } from "vitest";
import { buildMime, type MimeInput } from "./send.js";

const base: MimeInput = {
  fromName: "Bot", from: "bot-1@mail.naelao.test", to: ["ana@customer.example"], cc: [], subject: "Hi",
  text: "hello", html: null, messageId: "m1@mail.naelao.test", inReplyTo: null, references: [], date: new Date("2026-12-16T10:00:00Z"),
};
const headerBlock = (raw: string) => raw.split("\r\n\r\n")[0]!;

describe("bot mail headers (D12b.8.6)", () => {
  it("marks a first-contact bot message Auto-Submitted: auto-generated", () => {
    expect(headerBlock(buildMime(base))).toContain("Auto-Submitted: auto-generated");
  });

  it("marks a bot reply Auto-Submitted: auto-replied", () => {
    const raw = buildMime({ ...base, inReplyTo: "prev@customer.example", references: ["prev@customer.example"] });
    expect(headerBlock(raw)).toContain("Auto-Submitted: auto-replied");
    expect(headerBlock(raw)).not.toContain("auto-generated");
  });

  it("emits List-Unsubscribe only when a bulk unsubscribe target is supplied", () => {
    expect(headerBlock(buildMime(base))).not.toContain("List-Unsubscribe");
    const raw = buildMime({ ...base, listUnsubscribe: "<mailto:unsub-1@mail.naelao.test>, <https://mail.naelao.test/u/abc>" });
    expect(headerBlock(raw)).toContain("List-Unsubscribe: <mailto:unsub-1@mail.naelao.test>, <https://mail.naelao.test/u/abc>");
  });

  it("strips control characters from a supplied List-Unsubscribe value", () => {
    const raw = buildMime({ ...base, listUnsubscribe: "<https://x.example/u>\r\nBcc: evil@example.com" });
    expect(headerBlock(raw)).not.toMatch(/\r\nBcc:/);
  });
});
