import { describe, expect, it } from "vitest";
import { createDOStorage } from "../../../../tests/unit/helpers/sqlite-do-shim.js";
import { ABANDONED_RETENTION_MS, FINISHED_RETENTION_MS, SESSION_ACTIVITY_MIGRATION_SQL, SESSION_ACTIVITY_ROLE_RANK_MIGRATION_SQL, STALLED_AFTER_MS, SESSION_ENDED_STATUSES, boardText, clearSessionActivityBoard, deleteSessionActivity, deleteSessionActivityEverywhere,
  deleteSessionActivityForOwner, listVisibleSessionActivity,
  parseSessionActivity, upsertSessionActivity } from "./session-activity.js";

const fresh = () => { const storage = createDOStorage(); storage.sql.exec(SESSION_ACTIVITY_MIGRATION_SQL); storage.sql.exec(SESSION_ACTIVITY_ROLE_RANK_MIGRATION_SQL); return storage.sql as never; };
const write = (over: Record<string, unknown> = {}) => {
  const parsed = parseSessionActivity({ session_id: "s1", kind: "chat", owner_user_id: "alice", visibility: "project", goal_line: "Fix the title",
    state: "running", touched_paths: ["a.md"], ...over });
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
};
const alice = { userId: "alice", allowPresence: false };
const bob = { userId: "bob", allowPresence: false };

describe("D07.P15.d.1 session activity board", () => {
  it("replaces a session's row in place and bumps the revision only on a real change", () => {
    const sql = fresh();
    const first = upsertSessionActivity(sql, "p1", write(), 1000);
    expect(first).toEqual({ revision: 1, changed: true });
    expect(upsertSessionActivity(sql, "p1", write(), 2000)).toEqual({ revision: 1, changed: false });
    expect(upsertSessionActivity(sql, "p1", write({ touched_paths: ["a.md", "b.md"] }), 3000)).toEqual({ revision: 2, changed: true });
    expect(listVisibleSessionActivity(sql, "p1", alice, 3000).rows).toHaveLength(1);
  });

  it("shows a private chat to its owner in full and hides it from others unless presence is allowed, never with its goal line", () => {
    const sql = fresh();
    upsertSessionActivity(sql, "p1", write({ visibility: "private", goal_line: "Secret plan" }), 1000);
    expect(listVisibleSessionActivity(sql, "p1", alice, 1000).rows[0]).toMatchObject({ goal_line: "Secret plan", own: true });
    expect(listVisibleSessionActivity(sql, "p1", bob, 1000).rows).toEqual([]);
    const seen = listVisibleSessionActivity(sql, "p1", { userId: "bob", allowPresence: true }, 1000).rows[0]!;
    expect(seen).toMatchObject({ private: true, own: false, touched_paths: ["a.md"] });
    expect(seen).not.toHaveProperty("goal_line");
    expect(seen).not.toHaveProperty("owner_user_id");
  });

  it("shows heartbeat and project-visible rows to every member", () => {
    const sql = fresh();
    upsertSessionActivity(sql, "p1", write({ session_id: "hb", kind: "heartbeat", owner_user_id: null, goal_line: "Daily check" }), 1000);
    expect(listVisibleSessionActivity(sql, "p1", bob, 1000).rows[0]).toMatchObject({ kind: "heartbeat", goal_line: "Daily check" });
  });

  it("drops a crashed or long-expired parked row, later than finished ones", () => {
    const sql = fresh();
    upsertSessionActivity(sql, "p1", write({ session_id: "crashed", state: "running" }), 1000);
    upsertSessionActivity(sql, "p1", write({ session_id: "waiting", state: "parked" }), 1000);
    expect(listVisibleSessionActivity(sql, "p1", alice, 1000 + ABANDONED_RETENTION_MS).rows).toHaveLength(2);
    expect(listVisibleSessionActivity(sql, "p1", alice, 1001 + ABANDONED_RETENTION_MS).rows).toEqual([]);
  });

  it("marks a silent running row as stalled and drops finished rows after retention", () => {
    const sql = fresh();
    upsertSessionActivity(sql, "p1", write(), 1000);
    expect(listVisibleSessionActivity(sql, "p1", alice, 1000 + STALLED_AFTER_MS + 1).rows[0]!.state).toBe("stalled");
    upsertSessionActivity(sql, "p1", write({ session_id: "s2", state: "finished" }), 1000);
    expect(listVisibleSessionActivity(sql, "p1", alice, 1000 + FINISHED_RETENTION_MS + 1).rows.map((r) => r.session_id)).toEqual(["s1"]);
  });

  it("deleting a session removes its row and bumps the revision", () => {
    const sql = fresh();
    upsertSessionActivity(sql, "p1", write(), 1000);
    expect(deleteSessionActivity(sql, "p1", "s1")).toEqual({ revision: 2, removed: true });
    expect(deleteSessionActivity(sql, "p1", "s1")).toEqual({ revision: 2, removed: false });
    expect(listVisibleSessionActivity(sql, "p1", alice, 2000).rows).toEqual([]);
  });

  it("keeps boards apart", () => {
    const sql = fresh();
    upsertSessionActivity(sql, "p1", write(), 1000);
    expect(listVisibleSessionActivity(sql, "p2", alice, 1000).rows).toEqual([]);
  });

  it("scrubs secrets and control characters, bounds text and paths, and refuses malformed or ownerless chat rows", () => {
    expect(boardText(`token AKIA${"ABCDEFGHIJKLMNOP"}\nnext`, 120)).toBe("token [redacted] next");
    expect(boardText("x".repeat(500), 120)).toHaveLength(120);
    const many = parseSessionActivity({ session_id: "s", kind: "heartbeat", visibility: "project", state: "running", touched_paths: Array.from({ length: 40 }, (_, i) => `f${i}`) });
    expect(many.ok && many.value.touchedPaths).toHaveLength(20);
    expect(parseSessionActivity({ session_id: "s", kind: "chat", visibility: "project", state: "running" })).toEqual({ ok: false, error: "chat_requires_owner" });
    expect(parseSessionActivity({ session_id: "bad id", kind: "chat", visibility: "private", state: "running" })).toEqual({ ok: false, error: "invalid_session_id" });
    expect(parseSessionActivity({ session_id: "s", kind: "other", visibility: "private", state: "running" })).toEqual({ ok: false, error: "invalid_kind" });
  });

  it("removes a session from every board, a person's rows on every board, and a whole board, bumping each revision once", () => {
    const sql = fresh();
    upsertSessionActivity(sql, "p1", write({ session_id: "a", owner_user_id: "alice" }), 1000);
    upsertSessionActivity(sql, "p1", write({ session_id: "b", owner_user_id: "bob" }), 1000);
    upsertSessionActivity(sql, "p2", write({ session_id: "a", owner_user_id: "alice" }), 1000);
    expect(deleteSessionActivityEverywhere(sql, "a")).toBe(2);
    expect(listVisibleSessionActivity(sql, "p1", bob, 2000).rows.map(r => r.session_id)).toEqual(["b"]);
    expect(listVisibleSessionActivity(sql, "p2", bob, 2000).rows).toEqual([]);
    expect(deleteSessionActivityEverywhere(sql, "a")).toBe(0);
    upsertSessionActivity(sql, "p1", write({ session_id: "c", owner_user_id: "bob" }), 3000);
    expect(deleteSessionActivityForOwner(sql, "bob")).toBe(2);
    expect(listVisibleSessionActivity(sql, "p1", alice, 4000).rows).toEqual([]);
    upsertSessionActivity(sql, "p3", write({ session_id: "x" }), 5000);
    const before = listVisibleSessionActivity(sql, "p3", alice, 5000).revision;
    expect(clearSessionActivityBoard(sql, "p3")).toBe(1);
    expect(listVisibleSessionActivity(sql, "p3", alice, 5000)).toMatchObject({ rows: [], revision: before + 1 });
    expect(clearSessionActivityBoard(sql, "p3")).toBe(0);
    expect([...SESSION_ENDED_STATUSES].sort()).toEqual(["archived", "closed", "deleted", "ended"]);
  });

  it("hides a row from a reader below the writer's role rank, except from its own owner", () => {
    const sql = fresh();
    upsertSessionActivity(sql, "p1", { ...write({ owner_user_id: "alice" }), requiredRoleRank: 3 }, 1000);
    upsertSessionActivity(sql, "p1", { ...write({ session_id: "s2", owner_user_id: "carol" }), requiredRoleRank: 1 }, 1000);
    const seen = (userId: string, roleRank?: number) => listVisibleSessionActivity(sql, "p1", { userId, allowPresence: false, ...(roleRank === undefined ? {} : { roleRank }) }, 2000)
      .rows.map(r => r.session_id).sort();
    expect(seen("bob")).toEqual([]);
    expect(seen("bob", 1)).toEqual(["s2"]);
    expect(seen("bob", 3)).toEqual(["s1", "s2"]);
    expect(seen("alice", 0)).toEqual(["s1"]);
    // A change of rank alone is a change: readers must look again.
    expect(upsertSessionActivity(sql, "p1", { ...write({ owner_user_id: "alice" }), requiredRoleRank: 1 }, 3000).changed).toBe(true);
    expect(seen("bob", 1)).toEqual(["s1", "s2"]);
  });

  it("shows a heartbeat or schedule line to every member, but no conversation detail below the writer's rank", () => {
    const sql = fresh();
    upsertSessionActivity(sql, "p1", { ...write({ session_id: "hb", kind: "heartbeat", owner_user_id: null, visibility: "project" }), requiredRoleRank: 3 }, 1000);
    const row = (roleRank: number) => listVisibleSessionActivity(sql, "p1", { userId: "bob", allowPresence: false, roleRank }, 2000).rows[0];
    expect(row(0)).toMatchObject({ session_id: "hb", detail: false });
    expect(row(0)?.goal_line).toBeTruthy();
    expect(row(3)).toMatchObject({ detail: true });
  });
});
