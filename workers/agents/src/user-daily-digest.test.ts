import { describe, expect, it, vi } from "vitest";
import { composeUserDailyDigest, enqueueUserDailyDigests, handleUserDailyDigest, type DigestNotification } from "./user-daily-digest.js";

const NOW = Date.parse("2026-01-15T09:00:00Z");

const fixtures: DigestNotification[] = [
  { id: "1", kind: "run_completed", title: "Weekly report finished", status: "read", created_at: "2026-01-15 07:00:00" },
  { id: "2", kind: "routine_completed", title: "Inbox sweep ran", status: "unread", created_at: "2026-01-15T03:00:00Z" },
  { id: "3", kind: "approval_requested", title: "Approval needed: send invoice", severity: "warning", status: "unread", created_at: "2026-01-12T10:00:00Z" },
  { id: "4", kind: "approval_requested", title: "Approval needed: old one", severity: "warning", status: "read", created_at: "2026-01-15T08:00:00Z" },
  { id: "5", kind: "run_failed", title: "Sync failed for good", severity: "critical", status: "unread", created_at: "2026-01-15T06:00:00Z" },
  { id: "6", kind: "run_completed", title: "Too old to count", status: "read", created_at: "2026-01-13T06:00:00Z" },
  { id: "7", kind: "daily_digest", title: "Daily digest: yesterday", status: "unread", created_at: "2026-01-15T08:00:00Z" },
];

describe("composeUserDailyDigest", () => {
  it("summarises what got done, what waits on you and what failed from real items", () => {
    const digest = composeUserDailyDigest(fixtures, NOW)!;
    expect(digest).toMatchObject({ done: 2, waiting: 1, problems: 1 });
    expect(digest.title).toBe("Daily digest: 2 done, 1 waiting on you, 1 problem");
    expect(digest.body).toContain("Weekly report finished");
    expect(digest.body).toContain("Approval needed: send invoice");
    expect(digest.body).toContain("Sync failed for good");
    expect(digest.body).not.toContain("Too old to count");
    expect(digest.body).not.toContain("old one");
    expect(digest.body).not.toContain("Daily digest: yesterday");
  });

  it("leaves status incident notices out, so they are never mailed", () => {
    expect(composeUserDailyDigest([{ id: "8", kind: "status_incident", title: "Sign-in is failing", severity: "warning", status: "unread", created_at: "2026-01-15T08:00:00Z" }], NOW)).toBeNull();
    const digest = composeUserDailyDigest([...fixtures, { id: "9", kind: "status_incident", title: "Sign-in failed", severity: "critical", status: "unread", created_at: "2026-01-15T08:00:00Z" }], NOW)!;
    expect(digest.body).not.toContain("Sign-in failed");
  });

  it("batches fifty items into one short digest (D18.M2.3, T0-7)", () => {
    const many = Array.from({ length: 50 }, (_, i): DigestNotification => ({ id: String(i), kind: "run_completed", title: `Report ${i} finished`, status: "read", created_at: "2026-01-15T07:00:00Z" }));
    const digest = composeUserDailyDigest(many, NOW)!;
    expect(digest.done).toBe(50);
    expect(digest.body).toContain("- and 47 more");
    expect(digest.body.split("\n").length).toBeLessThan(10);
  });

  it("returns null when nothing happened and nothing waits", () => {
    expect(composeUserDailyDigest([fixtures[5]!, fixtures[6]!], NOW)).toBeNull();
    expect(composeUserDailyDigest([], NOW)).toBeNull();
  });
});

const prefRow = {
  space_id: "space-a", user_id: "user-a", tenant_id: "tenant-a",
  alert_decision: 1, alert_failure: 1, alert_sign_in: 1, alert_credits: 1, alert_routine: 1,
  quiet_enabled: 0, quiet_start: "22:00", quiet_end: "07:00", timezone: "UTC",
  digest_enabled: 1, digest_time: "08:00", digest_channel: "in_app", digest_last_local_date: null as string | null,
};

function db(row: typeof prefRow | null) {
  const runs: Array<{ sql: string; args: unknown[] }> = [];
  let claimed = row?.digest_last_local_date ?? null;
  return {
    runs,
    db: {
      prepare(sql: string) {
        return {
          bind(...args: unknown[]) {
            return {
              async all() { return { results: row ? [{ ...row, digest_last_local_date: claimed }] : [] }; },
              async first() { return row ? { ...row, digest_last_local_date: claimed } : null; },
              async run() {
                runs.push({ sql, args });
                if (sql.includes("digest_last_local_date IS NULL OR")) {
                  if (claimed === args[4]) return { meta: { changes: 0 } };
                  claimed = String(args[0]);
                  return { meta: { changes: 1 } };
                }
                if (sql.includes("AND digest_last_local_date = ?")) claimed = (args[0] as string | null);
                return { meta: { changes: 1 } };
              },
            };
          },
        };
      },
    } as unknown as D1Database,
  };
}

describe("user daily digest scheduling", () => {
  it("enqueues opted-in users whose local time has passed", async () => {
    expect(await enqueueUserDailyDigests({ PLATFORM_DB: db(prefRow).db, PLATFORM_SECRET: "s" }, NOW))
      .toEqual([{ kind: "user_daily_digest", spaceId: "space-a", tenantId: "tenant-a", userId: "user-a", localDate: "2026-01-15" }]);
    expect(await enqueueUserDailyDigests({ PLATFORM_DB: db({ ...prefRow, digest_last_local_date: "2026-01-15" }).db, PLATFORM_SECRET: "s" }, NOW)).toEqual([]);
    expect(await enqueueUserDailyDigests({ PLATFORM_DB: db(prefRow).db, PLATFORM_SECRET: "s" }, Date.parse("2026-01-15T07:59:00Z"))).toEqual([]);
  });

  it("records one in-app item for the user per local day", async () => {
    const store = db(prefRow);
    const created: unknown[] = [];
    const spaces = vi.fn(async (request: Request) => {
      if (request.method === "GET") {
        expect(new URL(request.url).searchParams.get("viewer_user_id")).toBe("user-a");
        return Response.json({ data: fixtures });
      }
      created.push(await request.json());
      return Response.json({ ok: true }, { status: 201 });
    });
    const env = { PLATFORM_DB: store.db, PLATFORM_SECRET: "s", SPACES_WORKER: { fetch: spaces } as unknown as Fetcher };
    const msg = { kind: "user_daily_digest" as const, spaceId: "space-a", tenantId: "tenant-a", userId: "user-a", localDate: "2026-01-15" };
    expect(await handleUserDailyDigest(env, msg, NOW)).toBe("recorded");
    expect(created).toEqual([expect.objectContaining({ kind: "daily_digest", recipient_user_id: "user-a", severity: "info" })]);
    // Redelivery the same day is a no-op.
    expect(await handleUserDailyDigest(env, msg, NOW)).toBe("not_due");
    expect(created).toHaveLength(1);
  });

  it("does not claim the day when the activity read fails, and releases it when recording fails", async () => {
    const msg = { kind: "user_daily_digest" as const, spaceId: "space-a", tenantId: "tenant-a", userId: "user-a", localDate: "2026-01-15" };
    const readFail = db(prefRow);
    expect(await handleUserDailyDigest({ PLATFORM_DB: readFail.db, PLATFORM_SECRET: "s",
      SPACES_WORKER: { fetch: async () => new Response("no", { status: 503 }) } as unknown as Fetcher }, msg, NOW)).toBe("unavailable");
    expect(readFail.runs).toHaveLength(0);

    const writeFail = db(prefRow);
    const env = { PLATFORM_DB: writeFail.db, PLATFORM_SECRET: "s", SPACES_WORKER: { fetch: async (r: Request) =>
      r.method === "GET" ? Response.json({ data: fixtures }) : new Response("no", { status: 500 }) } as unknown as Fetcher };
    expect(await handleUserDailyDigest(env, msg, NOW)).toBe("unavailable");
    expect(await enqueueUserDailyDigests(env, NOW)).toHaveLength(1); // released, so the next tick retries
  });

  it("also emails the digest to the member's verified address when they chose email", async () => {
    const msg = { kind: "user_daily_digest" as const, spaceId: "space-a", tenantId: "tenant-a", userId: "user-a", localDate: "2026-01-15" };
    const sent: Array<Record<string, unknown>> = [];
    const env = {
      PLATFORM_DB: db({ ...prefRow, digest_channel: "email", email: "a@example.com" } as typeof prefRow).db, PLATFORM_SECRET: "s",
      SPACES_WORKER: { fetch: async (r: Request) => r.method === "GET" ? Response.json({ data: fixtures }) : Response.json({ ok: true }, { status: 201 }) } as unknown as Fetcher,
      NOTIFICATIONS_WORKER: { fetch: async (r: Request) => { sent.push(await r.json() as Record<string, unknown>); return new Response("down", { status: 503 }); } } as unknown as Fetcher,
    };
    // A failed send leaves the recorded Activity item as it is.
    expect(await handleUserDailyDigest(env, msg, NOW)).toBe("recorded");
    expect(sent).toEqual([expect.objectContaining({ channel: "email", to: "a@example.com", user_id: "user-a", unsubscribe: "daily_digest" })]);
  });
});
