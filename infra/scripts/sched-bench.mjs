// SCHED-DST and SCHED-ACC (master spec D09.6). Model-free. Build first: pnpm --filter @naelao/events build.
// Usage: node infra/scripts/sched-bench.mjs [dst|acc]
import { computeNextRunInZone, parseCronExpression } from "../../packages/events/dist/index.js";

const MIN = 60_000, DAY = 86_400_000;
const zones = ["UTC", "Europe/Paris", "Europe/London", "Europe/Lisbon", "Europe/Moscow", "America/New_York",
  "America/Chicago", "America/Denver", "America/Los_Angeles", "America/Anchorage", "America/Sao_Paulo", "America/Santiago",
  "America/Havana", "America/St_Johns", "America/Mexico_City", "Africa/Cairo", "Africa/Casablanca", "Africa/Nairobi",
  "Asia/Kolkata", "Asia/Kathmandu", "Asia/Tehran", "Asia/Beirut", "Asia/Tokyo", "Asia/Gaza", "Australia/Sydney",
  "Australia/Lord_Howe", "Australia/Eucla", "Pacific/Auckland", "Pacific/Chatham", "Pacific/Apia"];
const expressions = ["0 0 * * *", "30 2 * * *", "0 3 * * *", "59 23 * * *", "30 1 * * 0", "0 9 * * 1-5",
  "15 */6 * * *", "0 * * * *", "45 2 1 * *", "0 12 29 2 *", "*/30 1-3 * * *", "0 2 25-31 3,10 0"];

const has = (field, value) => field.wildcard || [...field.values].includes(value);

/** Every real minute of the range as the wall clock of `tz`, encoded as a UTC millisecond of the wall fields. */
function wallMinutes(tz, from, to) {
  const format = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  const offsetAt = (ms) => {
    const p = Object.fromEntries(format.formatToParts(ms).map((part) => [part.type, Number(part.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - ms;
  };
  // Offsets change at most on whole quarter hours, and no more than once in six hours.
  const out = [];
  for (let block = from; block < to; block += 6 * 3_600_000) {
    const end = Math.min(to, block + 6 * 3_600_000), first = offsetAt(block), last = offsetAt(end - MIN);
    for (let ms = block; ms < end; ms += MIN) out.push(ms + (first === last ? first : offsetAt(ms)));
  }
  return out;
}

/** The rule, minute by minute: a wall minute fires the first time it is reached or jumped over. */
function oracle(walls, from, cron) {
  const matches = (wall) => {
    const d = new Date(wall);
    return has(cron.minute, d.getUTCMinutes()) && has(cron.hour, d.getUTCHours()) && has(cron.dayOfMonth, d.getUTCDate()) &&
      has(cron.month, d.getUTCMonth() + 1) && has(cron.dayOfWeek, d.getUTCDay());
  };
  const fires = [];
  let seen = walls[0];
  for (let i = 1; i < walls.length; i++) {
    if (walls[i] <= seen) continue;
    let hit = false;
    for (let wall = seen + MIN; wall <= walls[i] && !hit; wall += MIN) hit = matches(wall);
    if (hit) fires.push(from + i * MIN);
    seen = walls[i];
  }
  return fires;
}

function dst() {
  const from = Date.UTC(2027, 0, 1), to = Date.UTC(2032, 0, 1);
  let checked = 0, extra = 0, missing = 0;
  const slowest = { ms: 0, expr: "", tz: "" };
  for (const tz of zones) {
    const walls = wallMinutes(tz, from - DAY, to);
    for (const expr of expressions) {
      const want = oracle(walls, from - DAY, parseCronExpression(expr)).filter((ms) => ms >= from);
      const got = [];
      for (let cursor = from - 1; ;) {
        const started = performance.now();
        const next = computeNextRunInZone(expr, cursor, tz);
        const took = performance.now() - started;
        if (took > slowest.ms) Object.assign(slowest, { ms: took, expr, tz });
        if (next !== null && next < to) { got.push(next); cursor = next; continue; }
        // A leap-day expression has more than a year between fires: step on.
        if (next === null && cursor + 366 * DAY < to) { cursor += 366 * DAY; continue; }
        break;
      }
      const wanted = new Set(want), made = new Set(got);
      const lost = want.filter((ms) => !made.has(ms)), spare = got.filter((ms) => !wanted.has(ms));
      if (lost.length || spare.length || made.size !== got.length) console.log(tz, expr, "missing", lost.slice(0, 3).map((ms) => new Date(ms).toISOString()), "extra", spare.slice(0, 3).map((ms) => new Date(ms).toISOString()));
      checked += want.length; missing += lost.length; extra += spare.length + got.length - made.size;
    }
    process.stdout.write(".");
  }
  console.log(`\nSCHED-DST zones=${zones.length} expressions=${expressions.length} years=5 fires=${checked} missing=${missing} extra=${extra} slowest=${slowest.ms.toFixed(1)}ms ${slowest.tz} "${slowest.expr}"`);
}

async function acc() {
  // Node strips the types; the sweep itself is the code the agents worker runs.
  const { sweepDueScheduledJobs } = await import("../../workers/agents/src/scheduled-job-sweep.ts");
  const start = Date.UTC(2027, 2, 27), end = start + DAY;
  const crons = ["0 * * * *", "*/15 * * * *", "0 9 * * *", "30 2 * * *", "15 */3 * * *", "45 23 * * *", "0 0 * * *", "5,35 8-18 * * *", "*/17 * * * *", "0 12 * * 0"];
  const jobs = Array.from({ length: 1000 }, (_, i) => ({ id: `job-${String(i).padStart(4, "0")}`, space_id: "s", tenant_id: "t", project_id: "p",
    cron_expression: crons[i % crons.length], tz: zones[Math.floor(i / crons.length) % zones.length], last_run_at: null,
    created_at: new Date(start).toISOString(), consecutive_failures: 0, quiet_hours_start: null, quiet_hours_end: null, quiet_hours_timezone: "UTC", next_run_at: null }));
  const byId = new Map(jobs.map((job) => [job.id, job]));
  const db = { prepare: () => ({ bind: (...args) => ({
    all: async () => ({ results: jobs.filter((job) => (job.next_run_at === null || job.next_run_at <= args[0]) && job.id > args[1]).slice(0, args[2]) }),
    run: async () => { byId.get(args[1]).next_run_at = args[0]; return {}; },
  }) }) };
  const fired = new Map(jobs.map((job) => [job.id, []])), lateness = [];
  let slowestSweep = 0;
  // Cron triggers run late in their minute (:53 on staging); the queue holds each message for its delay.
  for (let minute = start; minute < end; minute += MIN) {
    const now = minute + 53_000, sent = [];
    const began = performance.now();
    await sweepDueScheduledJobs({ db, now, pageSize: 1000, quiet: () => false, send: (message, delay) => sent.push({ ...message, delivered: now + delay * 1000 }), broken: async (row, error) => { throw new Error(`${row.id} ${error}`); } });
    slowestSweep = Math.max(slowestSweep, performance.now() - began);
    for (const message of sent) { byId.get(message.jobId).last_run_at = message.delivered; fired.get(message.jobId).push(message.delivered); lateness.push(message.delivered - message.sweepKey * MIN); }
  }
  let expected = 0, missing = 0, extra = 0;
  for (const job of jobs) {
    const want = [];
    for (let at = computeNextRunInZone(job.cron_expression, start, job.tz); at !== null && at <= end; at = computeNextRunInZone(job.cron_expression, at, job.tz)) want.push(at);
    const got = fired.get(job.id);
    expected += want.length;
    missing += want.filter((ms) => !got.includes(ms)).length;
    extra += got.filter((ms) => !want.includes(ms)).length + got.length - new Set(got).size;
  }
  lateness.sort((a, b) => a - b);
  const q = (p) => lateness[Math.min(lateness.length - 1, Math.floor(p * lateness.length))] / 1000;
  console.log(`SCHED-ACC jobs=1000 zones=${zones.length} hours=24 fires=${expected} missing=${missing} extra=${extra} lateness p50=${q(0.5)}s p99=${q(0.99)}s slowestSweep=${slowestSweep.toFixed(0)}ms`);
}

if ((process.argv[2] ?? "dst") === "dst") dst(); else await acc();
