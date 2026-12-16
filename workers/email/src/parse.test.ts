import { describe, expect, it } from "vitest";
import { InboundLimitError, parseInboundMime } from "./parse.js";

const enc = (s: string) => new TextEncoder().encode(s);

const plain = [
  "From: Ana Ruiz <ana@customer.example>",
  "To: bot-1@mail.naelao.test",
  "Subject: Invoice question",
  "Message-ID: <abc123@customer.example>",
  "In-Reply-To: <prev@naelao.test>",
  "References: <root@naelao.test> <prev@naelao.test>",
  "Authentication-Results: mx.naelao.test; dmarc=pass header.from=customer.example",
  "MIME-Version: 1.0",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "Can you resend the invoice?",
].join("\r\n");

describe("parseInboundMime (unified inbound parser, D12b.8.4)", () => {
  it("returns sender, subject, Message-ID, threading ids, text and headers", async () => {
    const parsed = await parseInboundMime(enc(plain));
    expect(parsed.from).toBe("ana@customer.example");
    expect(parsed.subject).toBe("Invoice question");
    expect(parsed.messageId).toBe("abc123@customer.example");
    expect(parsed.inReplyTo).toBe("prev@naelao.test");
    expect(parsed.references).toEqual(["root@naelao.test", "prev@naelao.test"]);
    expect(parsed.text.trim()).toBe("Can you resend the invoice?");
    expect(parsed.headers.find((h) => h.key.toLowerCase() === "authentication-results")?.value)
      .toContain("dmarc=pass");
    expect(parsed.attachments).toEqual([]);
  });

  it("derives a stable fallback id from the raw bytes when Message-ID is missing", async () => {
    const noId = plain.replace(/^Message-ID:.*\r\n/m, "");
    const a = await parseInboundMime(enc(noId));
    const b = await parseInboundMime(enc(noId));
    expect(a.messageId).toMatch(/^raw-[0-9a-f]{64}$/);
    expect(a.messageId).toBe(b.messageId);
    expect(a.messageId).not.toBe((await parseInboundMime(enc(noId + "x"))).messageId);
  });

  it("rejects more than 10 attachments", async () => {
    const parts = Array.from({ length: 11 }, (_, i) =>
      `--b\r\nContent-Type: text/plain; name="f${i}.txt"\r\nContent-Disposition: attachment; filename="f${i}.txt"\r\n\r\nx\r\n`).join("");
    const mime = `From: a@x.example\r\nSubject: s\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nhi\r\n${parts}--b--\r\n`;
    await expect(parseInboundMime(enc(mime))).rejects.toMatchObject({ code: "too_many_attachments" });
  });

  it("rejects a single attachment over 10 MB", async () => {
    const big = "A".repeat(10 * 1024 * 1024 + 1);
    const mime = `From: a@x.example\r\nSubject: s\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="big.bin"\r\nContent-Transfer-Encoding: binary\r\n\r\n${big}\r\n--b--\r\n`;
    await expect(parseInboundMime(enc(mime))).rejects.toBeInstanceOf(InboundLimitError);
  });

  it("rejects a message over 20 MB before parsing", async () => {
    const bytes = new Uint8Array(20 * 1024 * 1024 + 1);
    await expect(parseInboundMime(bytes)).rejects.toMatchObject({ code: "message_too_large" });
  });

  it("collects https links from HTML parts and caps them at 32", async () => {
    const anchors = Array.from({ length: 40 }, (_, i) => `<a href="https://x.example/${i}">l</a>`).join("");
    const mime = `From: a@x.example\r\nSubject: s\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>${anchors}</p>`;
    const parsed = await parseInboundMime(enc(mime));
    expect(parsed.links.length).toBe(32);
    expect(parsed.text).toContain("l");
  });

  it("throws a parse error for input that has no sender", async () => {
    await expect(parseInboundMime(enc("Subject: no sender\r\n\r\nhi"))).rejects.toMatchObject({ code: "missing_sender" });
  });
});
