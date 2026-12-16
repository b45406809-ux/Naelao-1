// D18.M2.2 quiet hours. A user's window is local wall-clock time in their own time zone. Non-critical
// notifications that arrive inside the window are held until the window ends; the caller delays the queue
// message to that instant. Critical kinds ignore quiet hours (the caller checks the catalogue).

export interface QuietHours {
  /** Local start, "HH:MM" (24 h). */
  start: string;
  /** Local end, "HH:MM" (24 h). Start greater than end means the window crosses midnight. */
  end: string;
  /** IANA time zone, for example "America/Sao_Paulo". */
  timeZone: string;
}

const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;

function minutesOf(hm: string): number {
  const match = HM.exec(hm);
  if (!match) throw new Error("invalid_quiet_hours_time");
  return Number(match[1]) * 60 + Number(match[2]);
}

interface WallClock { year: number; month: number; day: number; hour: number; minute: number }

export function wallClock(instant: Date, timeZone: string): WallClock {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    .formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute") };
}

/** Offset in minutes of `timeZone` from UTC at `instant` (positive east of UTC). */
function offsetMinutes(instant: Date, timeZone: string): number {
  const wall = wallClock(instant, timeZone);
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  return Math.round((asUtc - Math.floor(instant.getTime() / 60_000) * 60_000) / 60_000);
}

/** The instant at which the local wall clock in `timeZone` reads year-month-day hh:mm. */
function instantOfWallClock(year: number, month: number, day: number, minuteOfDay: number, timeZone: string): Date {
  const naive = Date.UTC(year, month - 1, day, Math.floor(minuteOfDay / 60), minuteOfDay % 60);
  let guess = naive - offsetMinutes(new Date(naive), timeZone) * 60_000;
  // One correction pass handles the offset change between the guess and the target.
  guess = naive - offsetMinutes(new Date(guess), timeZone) * 60_000;
  return new Date(guess);
}

/**
 * Returns the instant the quiet window containing `now` ends, or null when `now` is outside quiet hours.
 * The end is the next local occurrence of `end` after `now`.
 */
export function quietWindowEnd(now: Date, quiet: QuietHours): Date | null {
  const start = minutesOf(quiet.start);
  const end = minutesOf(quiet.end);
  if (start === end) return null;
  const local = wallClock(now, quiet.timeZone);
  const minuteNow = local.hour * 60 + local.minute;
  const crossesMidnight = start > end;
  const inWindow = crossesMidnight ? minuteNow >= start || minuteNow < end : minuteNow >= start && minuteNow < end;
  if (!inWindow) return null;
  // Evening part of a midnight-crossing window ends the next local day; otherwise the end is today.
  const dayOffset = crossesMidnight && minuteNow >= start ? 1 : 0;
  const endDate = new Date(Date.UTC(local.year, local.month - 1, local.day + dayOffset));
  return instantOfWallClock(endDate.getUTCFullYear(), endDate.getUTCMonth() + 1, endDate.getUTCDate(), end, quiet.timeZone);
}
