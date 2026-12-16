// D18.M2.2 (T0-5, T0-6): quiet hours hold a notification until the local window ends; a DST change inside
// the window still releases at the right local time.
import { describe, expect, it } from "vitest";
import { quietWindowEnd } from "../../workers/notifications/src/quiet-hours";

const SAO_PAULO = { start: "22:00", end: "07:00", timeZone: "America/Sao_Paulo" };
const NEW_YORK = { start: "22:00", end: "07:00", timeZone: "America/New_York" };

describe("D18.M2.2 quiet hours", () => {
  it("T0-5: a notification at 23:30 local is held until 07:00 local the next day", () => {
    // 2026-12-16 23:30 in São Paulo (UTC-3) is 2026-12-17T02:30Z.
    const end = quietWindowEnd(new Date("2026-12-17T02:30:00Z"), SAO_PAULO);
    expect(end?.toISOString()).toBe("2026-12-17T10:00:00.000Z"); // 07:00 UTC-3
  });

  it("T0-5: a notification at 05:00 local is held until 07:00 the same morning", () => {
    const end = quietWindowEnd(new Date("2026-12-16T08:00:00Z"), SAO_PAULO); // 05:00 local
    expect(end?.toISOString()).toBe("2026-12-16T10:00:00.000Z");
  });

  it("outside the window nothing is held", () => {
    expect(quietWindowEnd(new Date("2026-12-16T15:00:00Z"), SAO_PAULO)).toBeNull(); // 12:00 local
  });

  it("T0-6: a DST start inside the window (US, 2026-03-08 02:00 jumps to 03:00) releases at 07:00 local", () => {
    // 2026-03-08 23:00 EST is 2026-03-09T04:00Z; 07:00 EDT on 2026-03-09 is 11:00Z.
    const end = quietWindowEnd(new Date("2026-03-09T04:00:00Z"), NEW_YORK);
    expect(end?.toISOString()).toBe("2026-03-09T11:00:00.000Z");
  });

  it("T0-6: a DST end inside the window (US, 2026-11-01 02:00 repeats) releases at 07:00 local", () => {
    // 2026-10-31 23:00 EDT is 2026-11-01T03:00Z; 07:00 EST on 2026-11-01 is 12:00Z.
    const end = quietWindowEnd(new Date("2026-11-01T03:00:00Z"), NEW_YORK);
    expect(end?.toISOString()).toBe("2026-11-01T12:00:00.000Z");
  });

  it("an equal start and end means no quiet hours", () => {
    expect(quietWindowEnd(new Date("2026-12-16T23:30:00Z"), { start: "07:00", end: "07:00", timeZone: "UTC" })).toBeNull();
  });
});
