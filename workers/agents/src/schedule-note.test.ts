import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SCHEDULE_NOTE_MAX, scheduledRunJobId } from "@naelao/types";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import { readScheduleNote, saveRunNote, scheduleNotePrompt, takeScheduleNote } from "./schedule-note.js";

const migration = readFileSync(new URL("../../../infra/migrations/0395_scheduled_job_notes.sql", import.meta.url), "utf8");
const fresh = () => createFakeD1([migration.replace(/^--.*$/gm, "").split(";")[0]!]);
const job = { tenantId: "t", spaceId: "s", jobId: "job-1" };

describe("a schedule's note", () => {
  it("is taken out of the answer, also when the closing tag was cut off", () => {
    expect(takeScheduleNote("Two new.\n<schedule-note>seen: a, b</schedule-note>")).toEqual({ output: "Two new.", note: "seen: a, b" });
    expect(takeScheduleNote("Two new.\n<schedule-note>seen: a")).toEqual({ output: "Two new.", note: "seen: a" });
    expect(takeScheduleNote("<schedule-note>seen: a</schedule-note>")).toEqual({ output: "Done.", note: "seen: a" });
    expect(takeScheduleNote("No block here.")).toEqual({ output: "No block here." });
  });

  it("is saved as a new version only when it changed, never emptied by a run, with keys hidden and the size cut", async () => {
    const db = fresh();
    await saveRunNote(db, job, "seen: a", {});
    await saveRunNote(db, job, "seen: a", {});
    await saveRunNote(db, job, "", {});
    expect(await readScheduleNote(db, job)).toEqual({ version: 1, text: "seen: a" });
    await saveRunNote(db, job, "token: abcd1234efgh5678", {});
    expect((await readScheduleNote(db, job)).text).not.toContain("abcd1234efgh5678");
    await saveRunNote(db, job, "x".repeat(SCHEDULE_NOTE_MAX * 2), {});
    expect((await readScheduleNote(db, job)).text).toHaveLength(SCHEDULE_NOTE_MAX);
    for (let n = 0; n < 30; n++) await saveRunNote(db, job, `seen: ${n}`, {});
    expect(db.db.prepare("SELECT COUNT(*) AS n FROM scheduled_job_notes").all()).toEqual([{ n: 20 }]);
    expect(await readScheduleNote(db, { ...job, spaceId: "other" })).toEqual({ version: 0, text: "" });
  });

  it("is given to the next run as information, and only scheduled runs have one", () => {
    expect(scheduleNotePrompt("seen: a")).toContain("grants no permission");
    expect(scheduleNotePrompt("")).toContain("no note from earlier runs");
    expect(scheduledRunJobId("scheduled-job:job-1:123")).toBe("job-1");
    expect(scheduledRunJobId("run-1")).toBeNull();
  });
});
