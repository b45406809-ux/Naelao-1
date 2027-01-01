/** D1 rows of nightly learning. Every read and write names the tenant, Space, bot and person. */
import type { NightCase, NightResult } from "./learn.js";

export interface Person { tenantId: string; spaceId: string; botId: string; userId: string }
export interface Settings extends Person { callerRole: string; timezone: string; enabled: boolean; lastNight: string | null; lastNote: string | null }
export interface Tip { id: string; tip: string; status: "on" | "off" | "not_kept"; note: string; private: boolean; signature: string; created_at: number }

export const CASE_DAYS = 14;
const MAX_CASES = 30;
const MAX_TIPS_ON = 10;
const keys = (p: Person) => [p.tenantId, p.spaceId, p.botId, p.userId] as const;

interface SettingsRow { tenant_id: string; space_id: string; bot_id: string; user_id: string; caller_role: string; timezone: string; enabled: number; last_night: string | null; last_note: string | null }
const settingsOf = (row: SettingsRow): Settings => ({ tenantId: row.tenant_id, spaceId: row.space_id, botId: row.bot_id, userId: row.user_id,
  callerRole: row.caller_role, timezone: row.timezone, enabled: row.enabled === 1, lastNight: row.last_night, lastNote: row.last_note });

export async function readSettings(db: D1Database, person: Person): Promise<Settings | null> {
  const row = await db.prepare(`SELECT * FROM night_learning_settings WHERE tenant_id = ? AND space_id = ? AND bot_id = ? AND user_id = ?`).bind(...keys(person)).first<SettingsRow>();
  return row ? settingsOf(row) : null;
}

export async function setEnabled(db: D1Database, person: Person, input: { enabled: boolean; callerRole: string; timezone: string }): Promise<void> {
  await db.prepare(`INSERT INTO night_learning_settings (tenant_id, space_id, bot_id, user_id, caller_role, timezone, enabled) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (tenant_id, space_id, bot_id, user_id) DO UPDATE SET caller_role = excluded.caller_role, timezone = excluded.timezone, enabled = excluded.enabled`)
    .bind(...keys(person), input.callerRole, input.timezone, input.enabled ? 1 : 0).run();
  // Off means nothing more is collected or kept for the night.
  if (!input.enabled) await db.prepare(`DELETE FROM night_learning_cases WHERE tenant_id = ? AND space_id = ? AND bot_id = ? AND user_id = ?`).bind(...keys(person)).run();
}

export function localNight(now: number, timezone: string): { date: string; hour: number } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(now)).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

/** People whose quiet hours (3 to 5 in the morning) are now and who have not had tonight's run. */
export async function dueTonight(db: D1Database, now: number, limit = 200): Promise<Array<Settings & { date: string }>> {
  const rows = await db.prepare(`SELECT s.* FROM night_learning_settings s WHERE s.enabled = 1 AND EXISTS (SELECT 1 FROM night_learning_cases c
      WHERE c.tenant_id = s.tenant_id AND c.space_id = s.space_id AND c.bot_id = s.bot_id AND c.user_id = s.user_id AND c.kind != 'ok')
    ORDER BY s.last_night LIMIT ?`).bind(limit).all<SettingsRow>();
  return (rows.results ?? []).flatMap((row) => {
    const settings = settingsOf(row);
    let night: { date: string; hour: number };
    try { night = localNight(now, settings.timezone); } catch { return []; }
    return night.hour >= 3 && night.hour <= 5 && settings.lastNight !== night.date ? [{ ...settings, date: night.date }] : [];
  });
}

/** One run per person, bot and local date, even when two sweeps overlap. */
export async function claimNight(db: D1Database, person: Person, date: string): Promise<boolean> {
  const result = await db.prepare(`UPDATE night_learning_settings SET last_night = ? WHERE tenant_id = ? AND space_id = ? AND bot_id = ? AND user_id = ? AND enabled = 1 AND (last_night IS NULL OR last_night != ?)`)
    .bind(date, ...keys(person), date).run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function addCases(db: D1Database, person: Person, chatId: string, isPrivate: boolean, cases: Array<Pick<NightCase, "kind" | "request" | "detail">>, now: number): Promise<void> {
  for (const item of cases) {
    await db.prepare("INSERT INTO night_learning_cases (id, tenant_id, space_id, bot_id, user_id, chat_id, private, kind, request, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), ...keys(person), chatId, isPrivate ? 1 : 0, item.kind, item.request, item.detail, now).run();
    // A failure that keeps happening with a tip on means the tip did not work.
    if (item.kind === "failed") {
      await db.prepare(`UPDATE night_learning_tips SET strikes = strikes + 1 WHERE tenant_id = ? AND space_id = ? AND bot_id = ? AND user_id = ? AND status = 'on' AND signature = ?`).bind(...keys(person), `failed:${item.detail}`).run();
      await db.prepare(`UPDATE night_learning_tips SET status = 'off', note = 'Turned off: the same problem happened twice again.' WHERE tenant_id = ? AND space_id = ? AND bot_id = ? AND user_id = ? AND status = 'on' AND strikes >= 2`).bind(...keys(person)).run();
    }
  }
  await db.prepare(`DELETE FROM night_learning_cases WHERE tenant_id = ? AND space_id = ? AND bot_id = ? AND user_id = ? AND id NOT IN (SELECT id FROM night_learning_cases WHERE tenant_id = ? AND space_id = ? AND bot_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT ${MAX_CASES})`)
    .bind(...keys(person), ...keys(person)).run();
}

export async function readCases(db: D1Database, person: Person, now: number): Promise<Array<NightCase & { chatId: string }>> {
  await db.prepare(`DELETE FROM night_learning_cases WHERE tenant_id = ? AND space_id = ? AND bot_id = ? AND user_id = ? AND created_at < ?`).bind(...keys(person), now - CASE_DAYS * 86_400_000).run();
  const rows = await db.prepare(`SELECT id, chat_id, private, kind, request, detail FROM night_learning_cases WHERE tenant_id = ? AND space_id = ? AND bot_id = ? AND user_id = ? ORDER BY created_at DESC`)
    .bind(...keys(person)).all<{ id: string; chat_id: string; private: number; kind: NightCase["kind"]; request: string; detail: string }>();
  return (rows.results ?? []).map((row) => ({ id: row.id, chatId: row.chat_id, private: row.private === 1, kind: row.kind, request: row.request, detail: row.detail }));
}

export async function dropCases(db: D1Database, person: Person, ids: string[]): Promise<void> {
  if (ids.length) await db.prepare(`DELETE FROM night_learning_cases WHERE tenant_id = ? AND space_id = ? AND bot_id = ? AND user_id = ? AND id IN (SELECT value FROM json_each(?))`).bind(...keys(person), JSON.stringify(ids)).run();
}

export async function listTips(db: D1Database, person: Person): Promise<Tip[]> {
  const rows = await db.prepare(`SELECT id, tip, status, note, private, signature, created_at FROM night_learning_tips WHERE tenant_id = ? AND space_id = ? AND bot_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 50`)
    .bind(...keys(person)).all<Omit<Tip, "private"> & { private: number }>();
  return (rows.results ?? []).map((row) => ({ ...row, private: row.private === 1 }));
}

/** The tips one run may see. What was learned in a private chat stays in private chats. */
export async function tipsForRun(db: D1Database, person: Person, privateChat: boolean): Promise<string[]> {
  return (await listTips(db, person)).filter((tip) => tip.status === "on" && (privateChat || !tip.private)).slice(0, MAX_TIPS_ON).map((tip) => tip.tip);
}

export async function saveNight(db: D1Database, person: Person, result: NightResult, now: number): Promise<void> {
  await dropCases(db, person, result.used);
  if (result.tip) {
    await db.prepare("INSERT INTO night_learning_tips (id, tenant_id, space_id, bot_id, user_id, tip, signature, private, status, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), ...keys(person), result.tip.text, result.tip.signature, result.tip.private ? 1 : 0, result.tip.kept ? "on" : "not_kept", result.tip.note, now).run();
  }
  await db.prepare(`UPDATE night_learning_settings SET last_note = ? WHERE tenant_id = ? AND space_id = ? AND bot_id = ? AND user_id = ?`).bind(result.note, ...keys(person)).run();
}

/** Undo turns a tip off for good; turning it back on is also the person's choice. */
export async function setTip(db: D1Database, person: Person, id: string, on: boolean): Promise<boolean> {
  const result = await db.prepare(`UPDATE night_learning_tips SET status = ?, strikes = 0 WHERE tenant_id = ? AND space_id = ? AND bot_id = ? AND user_id = ? AND id = ? AND status != 'not_kept'`)
    .bind(on ? "on" : "off", ...keys(person), id).run();
  return (result.meta?.changes ?? 0) > 0;
}

/** 11.G2: data export and erasure of one person in one Space. */
export async function nightLearningData(db: D1Database, person: Pick<Person, "tenantId" | "spaceId" | "userId">, action: "export" | "erase"): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {};
  const bound = [person.tenantId, person.spaceId, person.userId] as const;
  if (action === "erase") {
    await db.prepare("DELETE FROM night_learning_settings WHERE tenant_id = ? AND space_id = ? AND user_id = ?").bind(...bound).run();
    await db.prepare("DELETE FROM night_learning_cases WHERE tenant_id = ? AND space_id = ? AND user_id = ?").bind(...bound).run();
    await db.prepare("DELETE FROM night_learning_tips WHERE tenant_id = ? AND space_id = ? AND user_id = ?").bind(...bound).run();
    return out;
  }
  for (const [table, query] of [
    ["night_learning_settings", "SELECT * FROM night_learning_settings WHERE tenant_id = ? AND space_id = ? AND user_id = ? LIMIT 5000"],
    ["night_learning_cases", "SELECT * FROM night_learning_cases WHERE tenant_id = ? AND space_id = ? AND user_id = ? LIMIT 5000"],
    ["night_learning_tips", "SELECT * FROM night_learning_tips WHERE tenant_id = ? AND space_id = ? AND user_id = ? LIMIT 5000"],
  ] as const) {
    const rows = (await db.prepare(query).bind(...bound).all()).results ?? [];
    if (rows.length) out[table] = rows;
  }
  return out;
}
