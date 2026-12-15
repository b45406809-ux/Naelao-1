/**
 * Pure helpers for SpaceDO's GET /agent-analytics: the per-day, per-bot run series and the per-bot
 * totals. Kept free of storage so the aggregation can be unit-tested against plain rows.
 *
 * A "bot" is the project a run belonged to; runs without a project are the Space assistant's and
 * use bot_id null.
 */

export interface DailyBotRow {
  day: string;
  project_id: string | null;
  runs: number;
  credits: number | null;
}

export interface BotTotalsRow {
  project_id: string | null;
  completed: number;
  failed: number;
  credits: number | null;
}

export interface DailyPoint {
  day: string;
  runs: number;
  credits: number;
  by_bot: Array<{ bot_id: string | null; runs: number; credits: number }>;
}

export interface BotTotal {
  bot_id: string | null;
  name: string;
  runs: number;
  completed: number;
  failed: number;
  success_rate: number | null;
  credits: number;
}

export const SPACE_ASSISTANT_BOT_NAME = "Space assistant";

/** Accepted analytics windows. 14 days matches the board's default period switch. */
export function parseAnalyticsWindowDays(value: string | null): 7 | 14 | 30 | 90 {
  if (value === "14d") return 14;
  if (value === "30d") return 30;
  if (value === "90d") return 90;
  return 7;
}

/**
 * One point per calendar day (UTC) for the whole window, oldest first, zero-filled, each split by
 * bot. Every day is returned (also for 90 days) so no runs are dropped; the page groups long
 * windows into weeks itself.
 */
export function buildDailyBotSeries(windowDays: number, rows: ReadonlyArray<DailyBotRow>, now: Date = new Date()): DailyPoint[] {
  const byDay = new Map<string, DailyPoint>();
  const days: DailyPoint[] = [];
  for (let i = windowDays - 1; i >= 0; i--) {
    const day = new Date(now.getTime() - i * 86_400_000).toISOString().slice(0, 10);
    const point: DailyPoint = { day, runs: 0, credits: 0, by_bot: [] };
    byDay.set(day, point);
    days.push(point);
  }
  for (const row of rows) {
    const point = byDay.get(row.day);
    if (!point || row.runs <= 0) continue;
    const credits = row.credits ?? 0;
    point.runs += row.runs;
    point.credits += credits;
    const existing = point.by_bot.find((b) => b.bot_id === (row.project_id ?? null));
    if (existing) {
      existing.runs += row.runs;
      existing.credits += credits;
    } else {
      point.by_bot.push({ bot_id: row.project_id ?? null, runs: row.runs, credits });
    }
  }
  for (const point of days) point.by_bot.sort((a, b) => b.runs - a.runs || String(a.bot_id).localeCompare(String(b.bot_id)));
  return days;
}

/** Per-bot totals, most runs first, named from the Space's projects. */
export function buildBotTotals(rows: ReadonlyArray<BotTotalsRow>, nameById: ReadonlyMap<string, string>): BotTotal[] {
  return rows
    .map((row) => {
      const runs = row.completed + row.failed;
      return {
        bot_id: row.project_id ?? null,
        name: row.project_id ? (nameById.get(row.project_id) ?? "Removed bot") : SPACE_ASSISTANT_BOT_NAME,
        runs,
        completed: row.completed,
        failed: row.failed,
        success_rate: runs > 0 ? Number((row.completed / runs).toFixed(3)) : null,
        credits: row.credits ?? 0,
      };
    })
    .sort((a, b) => b.runs - a.runs || b.credits - a.credits);
}
