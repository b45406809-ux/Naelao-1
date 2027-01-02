import { describe, expect, it } from "vitest";
import { onePerSchedule } from "./session-common";

const chat = (id: string, updated_at: string, schedule_id?: string) => ({ id, updated_at, ...(schedule_id ? { schedule_id } : {}) });

describe("one row for each schedule", () => {
  const list = [chat("old", "2027-01-01", "j1"), chat("plain", "2027-01-01"), chat("new", "2027-01-02", "j1"), chat("other", "2027-01-01", "j2")];
  it("keeps the newest chat of each schedule and every other chat", () => {
    expect(onePerSchedule(list).map((item) => item.id)).toEqual(["plain", "new", "other"]);
  });
  it("also keeps the chat that is open", () => {
    expect(onePerSchedule(list, "old").map((item) => item.id)).toEqual(["old", "plain", "new", "other"]);
  });
});
