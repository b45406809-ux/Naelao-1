import { describe, it, expect } from "vitest";
// @ts-expect-error plain JS Pages Function
import { onRequestPost, onRequest } from "../../sites/functions/api/waitlist.js";

// D23.M2.1: the naelao.com waitlist form posts to a Pages Function that stores one row per valid email.

function fakeDb(recent = 0) {
  const rows: string[] = [];
  return {
    rows,
    prepare(sql: string) {
      return {
        first: async () => ({ n: recent }),
        bind: (email: string) => ({ run: async () => { if (!rows.includes(email)) rows.push(email); } }),
        sql,
      };
    },
  };
}

const post = (fields: Record<string, string>, headers: Record<string, string> = {}) => {
  const body = new URLSearchParams(fields);
  return new Request("https://naelao.com/api/waitlist", { method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded", ...headers } });
};

describe("D23 waitlist function", () => {
  it("stores a valid email lowercased and redirects to the thank-you page", async () => {
    const db = fakeDb();
    const res = await onRequestPost({ request: post({ email: "  Jo@Example.com " }), env: { WAITLIST_DB: db } });
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toBe("/thanks");
    expect(db.rows).toEqual(["jo@example.com"]);
  });

  it("does not store the same email twice", async () => {
    const db = fakeDb();
    for (let i = 0; i < 2; i++) await onRequestPost({ request: post({ email: "a@example.com" }), env: { WAITLIST_DB: db } });
    expect(db.rows).toEqual(["a@example.com"]);
  });

  it("rejects malformed emails without writing", async () => {
    const db = fakeDb();
    for (const email of ["", "nope", "a@b", "a b@example.com", "x".repeat(260) + "@example.com"]) {
      const res = await onRequestPost({ request: post({ email }), env: { WAITLIST_DB: db } });
      expect(res.headers.get("Location")).toBe("/join-error");
    }
    expect(db.rows).toEqual([]);
  });

  it("silently drops honeypot submissions", async () => {
    const db = fakeDb();
    const res = await onRequestPost({ request: post({ email: "bot@example.com", company: "Acme" }), env: { WAITLIST_DB: db } });
    expect(res.headers.get("Location")).toBe("/thanks");
    expect(db.rows).toEqual([]);
  });

  it("refuses cross-origin posts and applies the hourly cap", async () => {
    const db = fakeDb();
    const cross = await onRequestPost({ request: post({ email: "a@example.com" }, { Origin: "https://evil.example" }), env: { WAITLIST_DB: db } });
    expect(cross.status).toBe(403);
    const capped = await onRequestPost({ request: post({ email: "a@example.com" }), env: { WAITLIST_DB: fakeDb(300) } });
    expect(capped.status).toBe(429);
    expect(db.rows).toEqual([]);
  });

  it("answers other methods with 405", async () => {
    expect(onRequest().status).toBe(405);
  });
});
