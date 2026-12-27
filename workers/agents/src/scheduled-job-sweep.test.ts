import { computeNextRunInZone } from "@naelao/events";
import { describe, expect, it } from "vitest";
import { sweepDueScheduledJobs, type DueSweepMessage, type DueSweepRow } from "./scheduled-job-sweep.js";

type Job = DueSweepRow & { next_run_at: number | null };

/** The two statements the sweep runs, over an array. */
function db(jobs: Job[]) {
  return { prepare: (sql: string) => ({ bind: (...args: unknown[]) => ({
    all: async () => ({ results: jobs.filter((job) => (job.next_run_at === null || job.next_run_at <= (args[0] as number)) && job.id > (args[1] as string))
      .sort((a, b) => a.id.localeCompare(b.id)).slice(0, args[2] as number) }),
    run: async () => {
      if (sql.includes("status = 'completed'")) jobs.find((job) => job.id === args[0])!.next_run_at = Number.MAX_SAFE_INTEGER;
      else jobs.find((job) => job.id === args[1])!.next_run_at = args[0] as number;
      return {};
    },
  }) }) } as unknown as D1Database;
}

const job = (id: string, cron: string, tz: string, createdAt: number): Job => ({ id, space_id: "s", tenant_id: "t", project_id: "p",
  cron_expression: cron, tz, last_run_at: null, created_at: new Date(createdAt).toISOString(), consecutive_failures: 0,
  quiet_hours_start: null, quiet_hours_end: null, quiet_hours_timezone: "UTC", next_run_at: null });

async function sweep(jobs: Job[], now: number, quiet = false) {
  const sent: DueSweepMessage[] = [], broken: string[] = [], delays: number[] = [];
  await sweepDueScheduledJobs({ db: db(jobs), now, pageSize: 3, quiet: () => quiet,
    send: (message, delay) => { sent.push(message); delays.push(delay); }, broken: async (row) => { broken.push(row.id); } });
  return { sent, broken, delays };
}

describe("per-minute due sweep (D09.8.9)", () => {
  // SCHED-ACC on a smaller set: every job fires exactly at each of its instants, in its own zone.
  it("fires each job on time over a simulated day", async () => {
    const start = Date.UTC(2027, 2, 27, 0, 0); // across the European spring clock change
    const crons = ["*/17 * * * *", "0 9 * * *", "30 2 * * *", "15 */3 * * *"];
    const zones = ["UTC", "Europe/Paris", "Asia/Kolkata", "America/Sao_Paulo"];
    const jobs = crons.flatMap((cron, i) => zones.map((tz, k) => job(`j${i}${k}`, cron, tz, start)));
    const fired = new Map<string, number[]>();
    for (let now = start + 60_000; now < start + 24 * 3_600_000; now += 60_000) {
      // The trigger runs late in its minute; the queue holds each message for its delay.
      const { sent, delays } = await sweep(jobs, now + 53_000);
      sent.forEach((message, index) => {
        const row = jobs.find((item) => item.id === message.jobId)!;
        const delivered = now + 53_000 + delays[index]! * 1_000;
        row.last_run_at = delivered; // the run succeeded
        fired.set(row.id, [...(fired.get(row.id) ?? []), delivered]);
      });
    }
    for (const row of jobs) {
      const expected: number[] = [];
      for (let at = computeNextRunInZone(row.cron_expression, start, row.tz!)!; at <= start + 24 * 3_600_000; at = computeNextRunInZone(row.cron_expression, at, row.tz!)!) expected.push(at);
      expect([row.id, fired.get(row.id) ?? []]).toEqual([row.id, expected]);
    }
  }, 60_000);

  it("offers an unfinished fire again later under a new key, and holds it during quiet hours", async () => {
    const start = Date.UTC(2027, 0, 1, 9, 0);
    const jobs = [job("busy", "0 10 * * *", "UTC", start)];
    const due = Date.UTC(2027, 0, 1, 10, 0);
    const keys: number[] = [];
    for (let late = 0; late <= 30; late++) keys.push(...(await sweep(jobs, due + late * 60_000)).sent.map((m) => m.sweepKey - due / 60_000));
    expect(keys).toEqual([0, 1, 5, 15, 30]);
    expect((await sweep(jobs, due, true)).sent).toEqual([]);
  });

  it("sends a job due within the next minute early, delayed to its due second", async () => {
    const jobs = [job("soon", "0 10 * * *", "UTC", Date.UTC(2027, 0, 1, 9, 0))];
    const result = await sweep(jobs, Date.UTC(2027, 0, 1, 9, 59, 53));
    expect(result.delays).toEqual([7]);
    expect(result.sent[0]!.sweepKey).toBe(Date.UTC(2027, 0, 1, 10, 0) / 60_000);
  });

  // T0-27 / T0-28: busy for three attempts, fires on the fourth; a spent one-shot is switched off, not re-fired.
  it("keeps offering a busy one-shot and never re-offers one that already ran", async () => {
    const jobs = [job("once", "0 10 1 1 *", "UTC", Date.UTC(2027, 0, 1, 9, 0))];
    const due = Date.UTC(2027, 0, 1, 10, 0);
    let attempts = 0;
    for (let late = 0; late < 20 && attempts < 4; late++) attempts += (await sweep(jobs, due + late * 60_000)).sent.length;
    expect(attempts).toBe(4);
    jobs[0]!.spent = 1;
    expect((await sweep(jobs, due + 30 * 60_000)).sent).toEqual([]);
    expect(jobs[0]!.next_run_at).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("reports an unreadable schedule and carries on", async () => {
    const jobs = [job("a", "not a cron", "UTC", 0), job("b", "0 * * * *", "Mars/Base", 0), job("c", "* * * * *", "UTC", Date.UTC(2027, 0, 1) - 60_000)];
    const result = await sweep(jobs, Date.UTC(2027, 0, 1));
    expect(result.broken).toEqual(["a", "b"]);
    expect(result.sent.map((m) => m.jobId)).toEqual(["c"]);
  });
});
