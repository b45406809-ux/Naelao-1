import { describe, expect, it } from "vitest";
import { shortAnswers, shortCall } from "./mcp-short-answer.js";

// Shaped as a real Gmail search answered on staging (its fields; the values are made up).
const message = (n: number) => ({ messageId: `m${n}`, threadId: `t${n}`, subject: "Quarterly numbers", sender: "a@example.com",
  messageTimestamp: "2026-01-01T00:00:00Z", messageText: "body ".repeat(800), labelIds: ["INBOX", "UNREAD"], attachmentList: [{ filename: "a.pdf" }],
  parts: [{ partId: "0", mimeType: "text/html", body: { data: "h".repeat(9_000) }, headers: Array.from({ length: 30 }, (_, i) => ({ name: `X-${i}`, value: "v".repeat(100) })) }], to: "me@example.com", preview: { body: "p".repeat(300), subject: "Quarterly numbers" } });
const answer = { result: { messages: [message(1)], nextPageToken: "abc", resultSizeEstimate: 201 } };

describe("a repeated lookup's short answer", () => {
  it("keeps what tells the items apart and says what it left out and how to get it", () => {
    const out = shortCall(answer) as { shortened: string; result: { messages: Record<string, unknown>[]; resultSizeEstimate: number; nextPageToken: string } };
    expect(out.result).toMatchObject({ nextPageToken: "abc", resultSizeEstimate: 201, messages: [{ messageId: "m1", threadId: "t1", subject: "Quarterly numbers", sender: "a@example.com", to: "me@example.com",
      messageTimestamp: "2026-01-01T00:00:00Z", labelIds: ["INBOX", "UNREAD"] }] });
    expect(out.shortened).toContain("parts");
    expect(out.shortened).toContain("preview");
    expect(out.shortened).toContain('"full": true');
    expect(JSON.stringify(out).length).toBeLessThan(600);
    expect(JSON.stringify(answer).length).toBeGreaterThan(7_000);
  });

  it("leaves a small answer as it is, with no note", () => {
    const small = { result: { messages: [{ messageId: "m1", threadId: "t1" }], resultSizeEstimate: 1 } };
    expect(shortCall(small)).toBe(small);
  });

  it("marks a long list and long text rather than dropping them unsaid", () => {
    const { answers, shortened } = shortAnswers([{ rows: [1, 2, 3, 4, 5], note: "n".repeat(100) }]);
    expect(answers[0]).toEqual({ rows: [1, 2, 3, "… 2 more"], note: `${"n".repeat(80)}… (20 more characters)` });
    expect(shortened).toContain("cut");
  });
});
