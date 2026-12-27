import { describe, expect, it } from "vitest";
import { quietWindowEnd } from "./quiet-hours.js";

// D18.M2.2 (T0-6): the window ends at the wall-clock time the person set, on both clock changes.
describe("quiet hours across a clock change", () => {
  const quiet = { start: "22:00", end: "07:00", timeZone: "Europe/London" };

  it("ends at 07:00 local when the clocks go forward inside the window", () => {
    // 29 March 2026: 01:00 GMT becomes 02:00 BST, so the night is an hour shorter.
    expect(quietWindowEnd(new Date("2026-03-28T23:00:00Z"), quiet)?.toISOString()).toBe("2026-03-29T06:00:00.000Z");
  });

  it("ends at 07:00 local when the clocks go back inside the window", () => {
    // 25 October 2026: 02:00 BST becomes 01:00 GMT, so the night is an hour longer.
    expect(quietWindowEnd(new Date("2026-10-24T22:00:00Z"), quiet)?.toISOString()).toBe("2026-10-25T07:00:00.000Z");
  });
});
