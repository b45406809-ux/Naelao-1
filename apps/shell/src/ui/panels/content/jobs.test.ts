import { describe, expect, it } from "vitest";
import type { ScheduledJob, ScheduledJobRevision, ScheduledJobRun } from "@/lib/api";
import { cronOf, jobChanges, jobTrouble, nameFrom, parseLimits, runLine, runWord, whenOf, whenWords } from "./jobs";

const limits = { actions: "", credits: "0", people: "", anyone: false, perRun: "", perDay: "" };

describe("jobs", () => {
  it("turns a choice into a timetable and back", () => {
    for (const cron of ["5 * * * *", "0 7 * * *", "30 15 * * 1-5", "0 8 * * 1", "*/15 * * * *", "0 9 1 * *", "0 */2 * * *"]) expect(cronOf(whenOf(cron))).toBe(cron);
    expect(whenOf("0 8 * * 7")).toMatchObject({ rhythm: "week", weekday: 0 });
  });
  it("says when it runs", () => {
    expect(["5 * * * *", "0 7 * * *", "30 15 * * 1-5", "0 8 * * 1", "*/15 * * * *", "0 9 1 * *", "0 */2 * * *"].map(whenWords)).toEqual(["every hour", "every day at 07:00", "weekdays at 15:30", "Mondays at 08:00", "every 15 minutes", "day 1 of each month at 09:00", "at its own times"]);
    expect(nameFrom("  send me next week's   bookings. ")).toBe("Send me next week's bookings");
  });
  it("says how a run went", () => {
    const run = (patch: Partial<ScheduledJobRun>) => ({ outcome_status: "completed", duration_ms: 4200, skipped_busy: 0, error: null, ...patch }) as ScheduledJobRun;
    expect([runWord(run({})).text, runLine(run({ cost_credits: 3 }))]).toEqual(["Done", "4 s, 3 credits"]);
    expect(runLine(run({ outcome_status: "failed", error: "tool_step_failed", duration_ms: null }))).toBe("It stopped before it was done");
    expect(runLine(run({ outcome_status: "skipped", skipped_busy: 1, duration_ms: null }))).toBe("The bot was busy");
    const job = (patch: Partial<ScheduledJob>) => ({ enabled: 1, consecutive_failures: 0, ...patch }) as ScheduledJob;
    expect([jobTrouble(job({}), false), jobTrouble(job({}), true), jobTrouble(job({ consecutive_failures: 2 }), true), jobTrouble(job({ enabled: 0, consecutive_failures: 2 }), true)]).toEqual(["", "Late", "Failed 2 times in a row", ""]);
  });
  it("says what changed", () => {
    const first = { id: "1", author_kind: "owner", state: "superseded", cron_expression: "0 7 * * *", tz: "UTC", instruction_text: "a", source_chat_id: null, created_at: 1 } as ScheduledJobRevision;
    const [now, start] = jobChanges([{ ...first, id: "2", author_kind: "bot", state: "active", cron_expression: "0 8 * * *" }, first]);
    expect([now!.title, now!.text, start!.text]).toEqual(["The bot, asked in a chat, in use now", "Runs every day at 08:00, was every day at 07:00", "Made to run every day at 07:00"]);
  });
  it("checks limits", () => {
    expect(parseLimits(limits)).toEqual({ approved_actions: [], max_run_credits: 0 });
    expect(parseLimits({ ...limits, actions: "send_email, book", credits: "5", people: "a@b.co\n+49123", perRun: "2" })).toEqual({ approved_actions: ["send_email", "book"], max_run_credits: 5, outbound: { recipients: ["a@b.co", "+49123"], max_messages_per_run: 2 } });
    expect(parseLimits({ ...limits, anyone: true })).toMatchObject({ outbound: { recipients: [] } });
    expect(() => parseLimits({ ...limits, actions: "send_email" })).toThrow(/credit limit/);
  });
});
