import { describe, expect, it } from "vitest";
import type { ChannelExtensionInboxEvent } from "@/lib/api";
import { answerBy, canReplay, clientStatus, fromClient, fromMail, merge, pickItems, readOther, spell } from "./items";

const event = (over: Partial<ChannelExtensionInboxEvent> = {}): ChannelExtensionInboxEvent => ({ event_id: "e1", channel: "whatsapp", human_takeover: false, text: "Can you come on Friday?", status: "sent", error_code: null, reply_text: "Yes, at ten.", created_at: 1000, ...over });
const addon = { id: "a", name: "Bookings" };
const mail = (over = {}) => ({ id: "m1", direction: "inbound", channel: "email", sender: "ann@example.com", recipient: "bot@example.com", subject: "Quote", status: "received", created_at: "2026-01-02T10:00:00Z", ...over });

describe("inbox items", () => {
  it("knows which messages wait for a person", () => {
    expect(fromClient(event(), addon, "b").waiting).toBe(false);
    expect(fromClient(event({ human_takeover: true }), addon, "b").waiting).toBe(true);
    expect(fromClient(event({ human_takeover: true, human_reply_status: "sent" }), addon, "b").waiting).toBe(false);
    expect(fromClient(event({ status: "failed" }), addon, "b").waiting).toBe(true);
    expect(fromMail(mail({ direction: "outbound", status: "draft" }), undefined)).toMatchObject({ waiting: true, sub: "To bot@example.com, Waits for you" });
  });
  it("never says a reply arrived when that isn't sure", () => expect(clientStatus(event({ human_reply_status: "uncertain" }))).toBe("Not sure your reply arrived"));
  it("filters, searches client text and sorts newest first", () => {
    const items = [fromClient(event(), addon, "b"), fromMail(mail(), undefined)];
    expect(pickItems(items, { show: "all", channel: "", text: "" }).map((item) => item.kind)).toEqual(["mail", "client"]);
    expect(pickItems(items, { show: "all", channel: "whatsapp", text: "ten" })).toHaveLength(1);
    expect(pickItems(items, { show: "all", channel: "whatsapp", text: "monday" })).toHaveLength(0);
    expect(pickItems(items, { show: "you", channel: "", text: "" })).toHaveLength(0);
    expect(merge(items, items)).toHaveLength(2);
  });
  it("says when an answer is due", () => {
    const now = new Date(2026, 0, 2, 12, 0).getTime();
    expect(answerBy(null, now)).toBeNull();
    expect(answerBy(now + 60_000, now)?.late).toBe(false);
    expect(answerBy(now - 60_000, now)?.late).toBe(true);
    expect([5, 60, 240, 1440].map(spell)).toEqual(["5 minutes", "1 hour", "4 hours", "1 day"]);
  });
  it("keeps a rerun inside the limits", () => { expect(canReplay(" ")).toBe(false); expect(canReplay("a".repeat(2001))).toBe(false); expect(canReplay("é".repeat(2000))).toBe(true); expect(canReplay("Hi")).toBe(true); });
  it("reads wrapped messages and their files", () => {
    expect(readOther({ data: { message: { text: "Hello", attachments: [{ attachment_id: "f", filename: "a.pdf" }, { filename: "no id" }] } } })).toEqual({ text: "Hello", files: [{ id: "f", name: "a.pdf" }] });
    expect(readOther({ html: "<style>x{}</style><p>Hi <b>Ann</b></p>" }).text).toBe("Hi Ann");
    expect(readOther(null)).toEqual({ text: "", files: [] });
  });
});
