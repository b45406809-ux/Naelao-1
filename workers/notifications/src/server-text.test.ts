import { describe, expect, it } from "vitest";
import { localizeServerText, recipientLanguage, SERVER_LOCALES } from "./server-text.js";

const db = (rows: Record<string, string | null>) => ({
  prepare: (sql: string) => ({ bind: (value: string) => ({ first: async () => {
    const key = `${/product_end_users/.test(sql) ? "p" : "u"}:${/email/.test(sql.split("WHERE")[1] ?? "") ? "email" : "id"}:${value}`;
    return key in rows ? { preferred_language: rows[key] } : null;
  } }) }),
}) as unknown as D1Database;

describe("server-written text in the recipient's language", () => {
  it("translates the known titles and keeps the names in them", () => {
    for (const lang of SERVER_LOCALES) expect(localizeServerText("Ada mentioned you", lang)).toContain("Ada");
    expect(localizeServerText("Ada mentioned you", "ar")).toMatch(/[\u0600-\u06FF]/);
    expect(localizeServerText("Approval needed: 'mailer' wants to send_email", "fr-CA")).toMatch(/mailer.*send_email/);
    expect(localizeServerText("Approval needed: 'mailer' wants to send_email", "fr")).not.toContain("Approval needed");
    expect(localizeServerText("Your bot has a question", "es")).not.toContain("question");
    expect(localizeServerText("Payment needs attention", "zh")).toMatch(/[\u4e00-\u9fff]/);
  });
  it("leaves unknown text, English and unknown languages alone", () => {
    expect(localizeServerText("Can we ship on Friday?", "ar")).toBe("Can we ship on Friday?");
    expect(localizeServerText("Payment needs attention", "en-GB")).toBe("Payment needs attention");
    expect(localizeServerText("Payment needs attention", "de")).toBe("Payment needs attention");
    expect(localizeServerText("Payment needs attention", null)).toBe("Payment needs attention");
  });
  it("finds the language by user id, then end user, then address", async () => {
    expect(await recipientLanguage(db({ "u:id:u1": "ar" }), { userId: "u1" })).toBe("ar");
    expect(await recipientLanguage(db({ "p:id:e1": "fr" }), { userId: "e1" })).toBe("fr");
    expect(await recipientLanguage(db({ "u:email:a@b.co": "es" }), { email: "A@B.co" })).toBe("es");
    expect(await recipientLanguage(db({}), { userId: "x" })).toBeNull();
    expect(await recipientLanguage({ prepare: () => { throw new Error("no table"); } } as unknown as D1Database, { userId: "x" })).toBeNull();
  });
});
