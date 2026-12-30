import { describe, expect, it } from "vitest";
import { buckets, lastDays, runsOut } from "./trend";
import { ago, csv, timeOf, timeLeft } from "./format";
import { chartColors, crewRows, workLanes } from "./crew";
import { askHint, askTitle, details, isPayment, moneyOf, quickAnswers } from "./requests";
import type { PendingApproval, Project, ThreadSummary } from "@/lib/api";

const day = (date: string, runs: number) => ({ day: date, runs, credits: runs * 2, by_bot: [{ bot_id: "a", runs, credits: runs * 2 }] });
const request = (over: Partial<PendingApproval>): PendingApproval => ({ id: "1", run_id: "r", session_id: "s", tool_name: "gmail.send_email", tool_input: "{}", action_description: "", status: "pending", reject_reason: null, created_at: "2026-12-01 10:00:00", expires_at: 0, ...over });

describe("charts", () => {
  it("shows days, and weeks from Monday for a long period", () => {
    expect(buckets([day("2026-12-02", 1), day("2026-12-01", 2)]).map((item) => item.runs)).toEqual([2, 1]);
    const long = buckets(Array.from({ length: 90 }, (_, index) => day(new Date(Date.UTC(2026, 8, 7) + index * 86_400_000).toISOString().slice(0, 10), 1)));
    expect(long[0]).toMatchObject({ day: "2026-09-07", runs: 7, credits: 14 });
    expect(long.reduce((sum, item) => sum + item.runs, 0)).toBe(90);
  });
  it("keeps empty days", () => expect(lastDays({ "2026-12-02": 5 }, 3, Date.UTC(2026, 11, 3, 4))).toEqual([{ day: "2026-12-01", credits: 0 }, { day: "2026-12-02", credits: 5 }, { day: "2026-12-03", credits: 0 }]));
  it("says when credits run out only when it can be known", () => {
    const plan = { included_credits: 100, cycle_start: "2026-12-01T00:00:00Z", cycle_end: "2026-12-31T00:00:00Z" }, now = Date.UTC(2026, 11, 11);
    expect(runsOut(50, plan, now)).toMatchObject({ at: Date.UTC(2026, 11, 21), early: true });
    expect(runsOut(10, plan, now)?.early).toBe(false);
    expect(runsOut(0, plan, now)).toBeNull();
    expect(runsOut(50, null, now)).toBeNull();
  });
  it("gives every bot its own colour while there are enough", () => expect(new Set(chartColors([{ id: "a", color: "blue" }, { id: "b", color: "blue" }, { id: "c", color: "green" }]).values()).size).toBe(3));
});

describe("words", () => {
  it("reads database times as UTC", () => { expect(timeOf("2026-12-01 10:00:00")).toBe(Date.UTC(2026, 11, 1, 10)); expect(ago("2026-12-01 10:00:00", Date.UTC(2026, 11, 1, 12))).toBe("2 h ago"); });
  it("says how long a request is open", () => { expect(timeLeft(90 * 60_000, 0)).toBe("1 h left"); expect(timeLeft(5, 5)).toBe("Expired"); });
  it("does not let a cell run as a formula", () => expect(csv([["=1+1", "a,b"]])).toBe("'=1+1,\"a,b\"\r\n"));
});

describe("requests", () => {
  it("shows every value and the money", () => {
    expect(details('{"to":"a@b.c","notify":true}')).toEqual([{ key: "to", label: "To", value: "a@b.c" }, { key: "notify", label: "Notify", value: "Yes" }]);
    expect(moneyOf('{"total":"412.60","currency":"USD"}')).toBe("$412.60");
    expect(moneyOf('{"count":3}')).toBeNull();
  });
  it("names who it is for in one line", () => {
    const item = request({ tool_input: '{"to":"anna@harbor.example"}' });
    expect(askTitle(item)).toBe("Wants to send email");
    expect(askHint(item)).toBe("anna@harbor.example");
  });
  it("knows a payment by whole words", () => { expect(isPayment("commerce.create_payment")).toBe(true); expect(isPayment("display.show")).toBe(false); });
  it("offers one-tap answers only when they are few and short", () => {
    expect(quickAnswers(request({ kind: "question", question: "Keep it?", options_json: '["Keep it","Move it"]' }))).toEqual(["Keep it", "Move it"]);
    expect(quickAnswers(request({ kind: "question", question: "Which?", options_json: '["a","b","c"]' }))).toEqual([]);
  });
});

describe("crew", () => {
  const now = Date.UTC(2026, 11, 1, 12);
  const bot = (id: string, over: Partial<Project> = {}) => ({ id, name: id, status: "active", created_at: "2026-11-01T00:00:00Z", last_activity_at: null, ...over }) as Project;
  const thread = (id: string, project_id: string, over: Partial<ThreadSummary> = {}) => ({ id, project_id, title: id, status: "active", session_id: `s-${id}`, created_at: "2026-12-01T09:00:00Z", updated_at: "2026-12-01T10:00:00Z", ...over }) as ThreadSummary;
  it("puts who needs a person first, then who works", () => {
    const rows = crewRows([bot("idle"), bot("busy"), bot("asks"), bot("off", { bot_paused: 1 } as Partial<Project>)], [thread("1", "asks"), thread("2", "busy")], [{ session_id: "s-1" }], {}, now, (item) => item.id === "2");
    expect(rows.map((row) => [row.bot.id, row.state])).toEqual([["asks", "you"], ["busy", "working"], ["idle", "idle"], ["off", "paused"]]);
  });
  it("draws each session inside the day", () => {
    const { lanes } = workLanes([thread("1", "a"), thread("2", "gone")], (id) => id === "a", now);
    expect(lanes).toHaveLength(1);
    expect(lanes[0]!.spans[0]!.left + lanes[0]!.spans[0]!.width).toBeLessThanOrEqual(100);
  });
});
