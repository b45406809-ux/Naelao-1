// D20.M3.3 (T0-16, T0-17): per-space monotonic seq and a bounded catch-up buffer. Tested against real
// SQLite semantics (node:sqlite) through the same exec interface the Durable Object SQL storage exposes.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { EVENT_LOG_MAX_AGE_MS, EVENT_LOG_MAX_EVENTS, SpaceEventLog } from "../../workers/ws-gateway/src/event-log";

function sqliteExec(db: DatabaseSync) {
  return {
    exec(query: string, ...bindings: unknown[]): Record<string, unknown>[] {
      const statement = db.prepare(query);
      return /^\s*select/i.test(query) ? (statement.all(...(bindings as never[])) as Record<string, unknown>[]) : (statement.run(...(bindings as never[])), []);
    },
  };
}

const ALL = { kind: "space" as const };

function makeLog(clock: { now: number }) {
  return new SpaceEventLog(sqliteExec(new DatabaseSync(":memory:")), () => clock.now);
}

describe("D20.M3.3 per-space sequence and catch-up", () => {
  it("assigns a monotonic seq per space, independent between spaces", () => {
    const clock = { now: 1_000 };
    const log = makeLog(clock);
    expect(log.append("space-a", "x", {}, ALL)).toBe(1);
    expect(log.append("space-a", "x", {}, ALL)).toBe(2);
    expect(log.append("space-b", "x", {}, ALL)).toBe(1);
    expect(log.latestSeq("space-a")).toBe(2);
  });

  it("T0-16: a client that was away while 50 events happened gets all 50 in order", () => {
    const clock = { now: 1_000 };
    const log = makeLog(clock);
    for (let i = 0; i < 10; i += 1) log.append("space-a", "x", { i }, ALL);
    const lastSeen = log.latestSeq("space-a");
    for (let i = 10; i < 60; i += 1) log.append("space-a", "x", { i }, ALL);
    clock.now += 30_000;
    const result = log.replay("space-a", lastSeen);
    expect(result.kind).toBe("events");
    if (result.kind !== "events") return;
    expect(result.events.map((e) => e.seq)).toEqual(Array.from({ length: 50 }, (_, i) => lastSeen + 1 + i));
    expect(result.events[0]?.data).toEqual({ i: 10 });
    expect(result.events.at(-1)?.data).toEqual({ i: 59 });
  });

  it("T0-17: a gap larger than the buffer returns resync_required", () => {
    const clock = { now: 1_000 };
    const log = makeLog(clock);
    log.append("space-a", "x", {}, ALL);
    for (let i = 0; i < EVENT_LOG_MAX_EVENTS + 5; i += 1) log.append("space-a", "x", {}, ALL);
    expect(log.replay("space-a", 1)).toEqual({ kind: "resync_required", latestSeq: EVENT_LOG_MAX_EVENTS + 6 });
  });

  it("keeps only the newest 1,000 events per space", () => {
    const clock = { now: 1_000 };
    const log = makeLog(clock);
    for (let i = 0; i < EVENT_LOG_MAX_EVENTS + 10; i += 1) log.append("space-a", "x", {}, ALL);
    const latest = log.latestSeq("space-a");
    const result = log.replay("space-a", latest - 3);
    expect(result).toMatchObject({ kind: "events" });
    if (result.kind === "events") expect(result.events.map((e) => e.seq)).toEqual([latest - 2, latest - 1, latest]);
  });

  it("drops events older than 10 minutes, so a long absence resyncs", () => {
    const clock = { now: 1_000 };
    const log = makeLog(clock);
    log.append("space-a", "x", {}, ALL);
    log.append("space-a", "x", {}, ALL);
    clock.now += EVENT_LOG_MAX_AGE_MS + 1;
    log.append("space-a", "x", {}, ALL);
    expect(log.replay("space-a", 1)).toEqual({ kind: "resync_required", latestSeq: 3 });
  });

  it("treats a seq ahead of the server (or a non-integer) as resync_required", () => {
    const clock = { now: 1_000 };
    const log = makeLog(clock);
    log.append("space-a", "x", {}, ALL);
    expect(log.replay("space-a", 99).kind).toBe("resync_required");
    expect(log.replay("space-a", -1).kind).toBe("resync_required");
    expect(log.replay("space-a", Number.NaN).kind).toBe("resync_required");
  });

  it("returns nothing when the client is already current", () => {
    const clock = { now: 1_000 };
    const log = makeLog(clock);
    log.append("space-a", "x", {}, ALL);
    expect(log.replay("space-a", 1)).toEqual({ kind: "events", events: [] });
  });

  it("stores the audience with each event so replay can be filtered per socket", () => {
    const clock = { now: 1_000 };
    const log = makeLog(clock);
    log.append("space-a", "x", {}, { kind: "bot_owner", ownerUserId: "owner-1" });
    const result = log.replay("space-a", 0);
    expect(result.kind === "events" && result.events[0]?.audience).toEqual({ kind: "bot_owner", ownerUserId: "owner-1" });
  });
});
