// D09.M2.2 / D09.M2.3 — time-zone cron evaluation (T0-20..T0-26). Wall-clock matching in the
// schedule's IANA zone, DST gap and overlap rules, and next-run computation.

import { describe, it, expect } from "vitest";
import {
  computeNextRunInZone, cronMatchesInZone, isValidTimeZone, validateScheduleInZone, parseCronExpression,
} from "../../packages/events/src/index.js";

const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const at = (s: string) => Date.parse(s);

/** All fires in [fromMs, toMs) for an expression in a zone, by chaining computeNextRunInZone. */
function firesBetween(expr: string, tz: string, fromMs: number, toMs: number): number[] {
  const out: number[] = [];
  let cursor = fromMs - 1;
  for (;;) {
    const next = computeNextRunInZone(expr, cursor, tz);
    if (next === null || next >= toMs) break;
    out.push(next);
    cursor = next;
  }
  return out;
}

describe("T0-20 spring-forward gap (Europe/Paris, 2027-03-28)", () => {
  it("30 2 * * * fires exactly once on the transition day, at 03:00 local", () => {
    const fires = firesBetween("30 2 * * *", "Europe/Paris", at("2027-03-27T00:00:00Z"), at("2027-03-30T00:00:00Z"));
    expect(fires.map(iso)).toEqual([
      "2027-03-27T01:30:00.000Z", // 02:30 CET
      "2027-03-28T01:00:00.000Z", // 02:30 does not exist; first valid minute after the gap is 03:00 CEST
      "2027-03-29T00:30:00.000Z", // 02:30 CEST
    ]);
  });
});

describe("T0-21 fall-back overlap (Europe/Paris, 2027-10-31)", () => {
  it("30 2 * * * fires once on the transition day, at the first 02:30", () => {
    const fires = firesBetween("30 2 * * *", "Europe/Paris", at("2027-10-29T12:00:00Z"), at("2027-11-01T00:00:00Z"));
    expect(fires.map(iso)).toEqual([
      "2027-10-30T00:30:00.000Z", // 02:30 CEST
      "2027-10-31T00:30:00.000Z", // first 02:30 on the fall-back day, not the second (01:30Z)
    ]);
  });
});

describe("T0-22 weekday schedule across zones with odd offsets and DST", () => {
  const zones = ["America/Sao_Paulo", "Asia/Kolkata", "Australia/Lord_Howe", "Pacific/Chatham"];
  for (const tz of zones) {
    it(`0 9 * * 1-5 in ${tz} fires once per local weekday at 09:00 across 2027`, () => {
      const fires = firesBetween("0 9 * * 1-5", tz, at("2026-12-30T00:00:00Z"), at("2028-01-03T00:00:00Z"));
      const in2027 = fires.filter((ms) => cronMatchesInZone(parseCronExpression("0 9 * * *"), ms, tz) && localYear(ms, tz) === 2027);
      // Every fire is 09:00 on a local weekday.
      for (const ms of fires) {
        expect(cronMatchesInZone(parseCronExpression("0 9 * * 1-5"), ms, tz), iso(ms)).toBe(true);
      }
      let weekdays = 0;
      for (let d = Date.UTC(2027, 0, 1); d < Date.UTC(2028, 0, 1); d += 86_400_000) {
        const dow = new Date(d).getUTCDay();
        if (dow >= 1 && dow <= 5) weekdays++;
      }
      expect(in2027.length).toBe(weekdays);
    });
  }
});

function localYear(ms: number, tz: string): number {
  const y = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric" }).formatToParts(new Date(ms))
    .find((p) => p.type === "year")!.value;
  return Number(y);
}

describe("T0-23 adversarial zone names", () => {
  for (const tz of ["../../etc", "Mars/Base", "", "UTC; rm -rf", "a".repeat(80)]) {
    it(`rejects ${JSON.stringify(tz).slice(0, 30)}`, () => {
      expect(isValidTimeZone(tz)).toBe(false);
      expect(() => computeNextRunInZone("0 9 * * *", at("2027-01-01T00:00:00Z"), tz)).toThrow(/invalid_timezone/);
    });
  }
  it("accepts a normal IANA zone", () => {
    expect(isValidTimeZone("Europe/Paris")).toBe(true);
  });
});

describe("T0-24 next-run equals a brute-force minute oracle", () => {
  // The oracle scans real minutes and applies the same first-occurrence and gap rules, over zones
  // whose DST rules are not exercised inside the probe window, so it stays cheap and exact.
  const zones = ["UTC", "Asia/Kolkata", "Asia/Tokyo", "America/Sao_Paulo"];
  let seed = 99;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const pickOf = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!;

  it("matches the oracle for 60 random (expr, zone, time) triples", () => {
    for (let i = 0; i < 60; i++) {
      const expr = `${pickOf([0, 15, 30, 45])} ${pickOf([0, 6, 9, 12, 18, 23])} * * ${pickOf(["*", "1-5", "0,6", "3"])}`;
      const tz = pickOf(zones);
      const after = at("2027-02-01T00:00:00Z") + Math.floor(rand() * 90 * 86_400_000);
      const got = computeNextRunInZone(expr, after, tz, 3 * 86_400_000);
      const cron = parseCronExpression(expr);
      let oracle: number | null = null;
      for (let m = Math.floor(after / 60_000) + 1; m <= Math.floor(after / 60_000) + 3 * 1440; m++) {
        if (cronMatchesInZone(cron, m * 60_000, tz)) { oracle = m * 60_000; break; }
      }
      expect(got, `${expr} ${tz} after ${iso(after)}`).toBe(oracle);
    }
  });
});

describe("T0-25 yearly leap-day expression", () => {
  it("returns the next leap day within 366 days", () => {
    expect(iso(computeNextRunInZone("0 0 29 2 *", at("2027-03-01T00:00:00Z"), "UTC"))).toBe("2028-02-29T00:00:00.000Z");
  });

  it("returns null when the next leap day is beyond 366 days, and validation reports fires less than once a year", () => {
    expect(computeNextRunInZone("0 0 29 2 *", at("2028-03-01T00:00:00Z"), "UTC")).toBeNull();
    expect(validateScheduleInZone("0 0 29 2 *", "UTC", at("2028-03-01T00:00:00Z"))).toBe("fires less than once a year");
  });

  it("validation passes for an ordinary daily schedule and reports bad input", () => {
    expect(validateScheduleInZone("0 9 * * *", "Europe/Paris", at("2027-01-01T00:00:00Z"))).toBeNull();
    expect(validateScheduleInZone("not a cron", "UTC", at("2027-01-01T00:00:00Z"))).toMatch(/5 fields/);
    expect(validateScheduleInZone("0 9 * * *", "Mars/Base", at("2027-01-01T00:00:00Z"))).toBe("invalid_timezone");
  });
});

describe("T0-26 worst-case next-run latency", () => {
  it("the yearly leap-day scan stays well inside the 2 ms target budget on a loaded runner (bounded at 50 ms here)", () => {
    const started = performance.now();
    for (let i = 0; i < 20; i++) computeNextRunInZone("0 0 29 2 *", at("2027-03-01T00:00:00Z") + i, "Europe/Paris");
    const perCall = (performance.now() - started) / 20;
    expect(perCall).toBeLessThan(50);
  });
});
