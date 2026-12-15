import { describe, expect, it, vi, afterEach } from "vitest";
import { createFakeD1 } from "../../../../tests/stubs/d1-sqlite.js";
import { OUTBOX_SCHEMA, outboxTestSecret as secret, seedOutboxRow } from "./outbox-test-helpers.js";
import { dispatchPendingProductAuthEmails, MAX_ATTEMPTS } from "../product-auth-email-outbox.js";
import { pick, seededRandom, step, terminalStates, validateMachine } from "./machine.js";
import { PRODUCT_AUTH_EMAIL_OUTBOX_MACHINE as M, type AuthEmailOutboxStatus } from "./product-auth-email-outbox-machine.js";

describe("product_auth_email_outbox machine (data)", () => {
  it("is structurally sound with accepted/failed/cancelled terminal", () => {
    expect(validateMachine(M)).toEqual([]);
    expect(terminalStates(M).sort()).toEqual(["accepted", "cancelled", "failed"]);
  });
});

describe("product_auth_email_outbox real dispatcher conformance (property)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("every observed transition is allowed; terminal rows never move; 409 and exhausted rows end `failed`", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (let seed = 1; seed <= 40; seed++) {
      const rng = seededRandom(seed);
      const fake = createFakeD1(OUTBOX_SCHEMA);
      await seedOutboxRow(fake, "op");
      const responses = [
        () => Response.json({ delivered: true, provider_receipt_id: "r1" }),
        () => Response.json({ delivered: false }, { status: 409 }),
        () => Response.json({ delivered: false }, { status: 403 }),
        () => Response.json({ delivered: false }, { status: 502 }),
        () => { throw new Error("boom"); },
      ];
      const notify = { fetch: vi.fn(async () => pick(rng, responses)()) };
      let prev = "pending" as AuthEmailOutboxStatus;
      let prevAttempts = 0;
      for (let i = 0; i < 40; i++) {
        // out-of-order / redelivery: make the row due, sometimes expire a lease the way a crashed worker would
        fake.db.exec("UPDATE product_auth_email_outbox SET next_attempt_at=datetime('now','-1 second')");
        await dispatchPendingProductAuthEmails(fake, { PLATFORM_SECRET: secret, NOTIFICATIONS_WORKER: notify as never });
        if (rng() < 0.3) await dispatchPendingProductAuthEmails(fake, { PLATFORM_SECRET: secret, NOTIFICATIONS_WORKER: notify as never });
        const row = fake.db.prepare("SELECT status,attempt_count,last_error_code FROM product_auth_email_outbox WHERE operation_id='op'").get() as
          { status: AuthEmailOutboxStatus; attempt_count: number; last_error_code: string | null };
        if (M.states[prev] === "terminal") expect(row.status, `seed ${seed}`).toBe(prev);
        expect(row.attempt_count).toBeGreaterThanOrEqual(prevAttempts);
        if (row.status !== prev) {
          // reachable in one or more dispatcher steps (a dispatch pass can run claim+outcome together)
          const direct = M.transitions.some((t) => t.from.includes(prev) && t.to === row.status);
          const viaSending = step(M, prev, "claim") === "sending" && M.transitions.some((t) => t.from.includes("sending") && t.to === row.status);
          expect(direct || viaSending, `${prev}->${row.status}`).toBe(true);
        }
        if (row.last_error_code === "notification_http_409") expect(row.status === "failed" || row.status === "accepted").toBe(true);
        expect(row.attempt_count).toBeLessThanOrEqual(MAX_ATTEMPTS);
        prev = row.status; prevAttempts = row.attempt_count;
      }
      // after 40 passes nothing may still be pending: either finished or terminal
      expect(M.states[prev], `seed ${seed} ended ${prev}`).toBe("terminal");
    }
  });

  it("D-021: a 409 replay is terminal on the first attempt instead of retrying 12 times", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fake = createFakeD1(OUTBOX_SCHEMA);
    await seedOutboxRow(fake, "op");
    const notify = { fetch: vi.fn(async () => Response.json({ delivered: false }, { status: 409 })) };
    await dispatchPendingProductAuthEmails(fake, { PLATFORM_SECRET: secret, NOTIFICATIONS_WORKER: notify as never });
    expect(fake.db.prepare("SELECT status,attempt_count,last_error_code FROM product_auth_email_outbox").get())
      .toEqual({ status: "failed", attempt_count: 1, last_error_code: "notification_http_409" });
    expect(notify.fetch).toHaveBeenCalledTimes(1);
  });

  it("emits an operator log event once attempts reach the alert threshold", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fake = createFakeD1(OUTBOX_SCHEMA);
    await seedOutboxRow(fake, "op", { attempts: 5 });
    const notify = { fetch: vi.fn(async () => Response.json({}, { status: 502 })) };
    await dispatchPendingProductAuthEmails(fake, { PLATFORM_SECRET: secret, NOTIFICATIONS_WORKER: notify as never });
    expect(warn.mock.calls.map((c) => String(c[0])).some((l) => l.includes("product_auth_email_outbox_high_attempts"))).toBe(true);
  });
});
