import { describe, expect, it, vi } from "vitest";
import { buildCloudflareEmail, parseFromAddress, plainTextFromHtml, selectEmailProvider, sendViaCloudflareEmail } from "./email-provider.js";

describe("email provider selection", () => {
  it("prefers the Cloudflare binding, falls back to Resend, else none", () => {
    const EMAIL = { send: vi.fn() };
    expect(selectEmailProvider({ EMAIL, RESEND_API_KEY: "k" })).toBe("cloudflare_email");
    expect(selectEmailProvider({ RESEND_API_KEY: "k" })).toBe("resend");
    expect(selectEmailProvider({})).toBeNull();
  });
});

describe("cloudflare email message building", () => {
  it("defaults sender and reply-to and derives text from html", () => {
    const m = buildCloudflareEmail({}, { to: "a@b.com", subject: "Hi\r\nBcc: x@y.z", html: "<p>Hello &amp; welcome</p><a href=\"https://x.test/r\">Reset</a>" });
    expect(m.from).toEqual({ email: "no-reply@naelao.com", name: "Naelao" });
    expect(m.replyTo).toBe("owner@naelao.com");
    expect(m.subject).not.toMatch(/[\r\n]/);
    expect(m.text).toContain("Hello & welcome");
    expect(m.text).toContain("Reset (https://x.test/r)");
    expect(m.html).toContain("<p>");
  });
  it("honors EMAIL_FROM and per-message replyTo", () => {
    const m = buildCloudflareEmail({ EMAIL_FROM: "Acme <hi@acme.com>" }, { to: "a@b.com", replyTo: "r@acme.com", subject: "s", html: "x" });
    expect(m.from).toEqual({ email: "hi@acme.com", name: "Acme" });
    expect(m.replyTo).toBe("r@acme.com");
    expect(parseFromAddress("bare@x.com")).toBe("bare@x.com");
    expect(plainTextFromHtml("a<br>b")).toBe("a\nb");
  });
});

describe("cloudflare send failure handling", () => {
  it("returns the message id on success", async () => {
    const r = await sendViaCloudflareEmail({ send: async () => ({ messageId: "abc-123" }) }, buildCloudflareEmail({}, { to: "a@b.com", subject: "s", html: "x" }));
    expect(r).toEqual({ ok: true, messageId: "abc-123" });
  });
  it("maps coded errors to rejection, logs the code only", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const e = Object.assign(new Error("bad to secret@person.com link https://x/reset?token=t"), { code: "E_SENDER_NOT_VERIFIED" });
    const r = await sendViaCloudflareEmail({ send: async () => { throw e; } }, buildCloudflareEmail({}, { to: "a@b.com", subject: "s", html: "x" }));
    expect(r).toEqual({ ok: false, status: 422, code: "E_SENDER_NOT_VERIFIED" });
    const logged = err.mock.calls.flat().join(" ");
    expect(logged).toContain("E_SENDER_NOT_VERIFIED");
    expect(logged).not.toMatch(/secret@person|token=/);
    const rl = await sendViaCloudflareEmail({ send: async () => { throw Object.assign(new Error("x"), { code: "E_RATE_LIMIT_EXCEEDED" }); } }, buildCloudflareEmail({}, { to: "a@b.com", subject: "s", html: "x" }));
    expect(rl).toMatchObject({ ok: false, status: 429 });
    err.mockRestore();
  });
  it("treats TypeError as invalid and rethrows uncoded runtime errors as ambiguous", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const p = buildCloudflareEmail({}, { to: "a@b.com", subject: "s", html: "x" });
    expect(await sendViaCloudflareEmail({ send: async () => { throw new TypeError("no recipients"); } }, p)).toMatchObject({ ok: false, status: 400 });
    await expect(sendViaCloudflareEmail({ send: async () => { throw new Error("network"); } }, p)).rejects.toThrow("network");
    err.mockRestore();
  });
});
