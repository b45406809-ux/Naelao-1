import { describe, expect, it } from "vitest";
import { revisionChanges } from "./schedule-revisions";
import type { ScheduledJobRevision } from "./api";

const base: ScheduledJobRevision = { id: "1", revision_no: 1, author_kind: "owner", source_message_id: null, source_chat_id: null,
  instruction_text: "Say hello", direction: "neutral", state: "superseded", cron_expression: "0 9 * * 1", tz: "UTC", created_at: 0 };

describe("schedule revision history", () => {
  it("says what each revision changed, newest first", () => {
    const [newest, first] = revisionChanges([
      { ...base, id: "2", revision_no: 2, author_kind: "bot", state: "active", cron_expression: "0 9 * * 2", tz: "Europe/Lisbon" }, base]);
    expect(newest).toEqual({ id: "2", title: "The bot, asked in a chat · in use", chatId: null,
      changes: ["Schedule: 0 9 * * 1 → 0 9 * * 2", "Time zone: UTC → Europe/Lisbon"] });
    expect(first!.changes).toEqual(["Created", "Schedule: 0 9 * * 1 (UTC)"]);
  });
  it("names a change that leaves time and instructions alone", () => {
    expect(revisionChanges([{ ...base, id: "2" }, base])[0]!.changes).toEqual(["Limits or permissions changed"]);
  });
});
