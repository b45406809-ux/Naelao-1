import { t as st } from "@/lib/i18n/screens/words";
import { DEFAULT_MARGIN } from "@naelao/billing-core";

// Pure helpers for the Usage page (B3). 1 credit = $0.01.

export interface UsageSummary {
  period: { from: string; to: string };
  totals: { cost_credits: number; events: number; unpriced_events: number };
  by_category: Record<string, { cost_credits: number; events: number; unpriced_events: number }>;
  by_model: Array<{ model_id: string; tokens: number; cost_credits: number; events: number; unpriced_events: number }>;
  by_day: Record<string, number>;
  by_payer_kind: Record<string, { cost_credits: number; events: number; unpriced_events: number }>;
  by_payer_id: Record<string, { cost_credits: number; events: number; unpriced_events: number }>;
  by_project: Record<string, { cost_credits: number; events: number; unpriced_events: number }>;
  by_chat: Record<string, { cost_credits: number; events: number; unpriced_events: number }>;
  truncated: boolean;
  window_usage: UsageWindowSummary;
}

export type UsageWindowKey = "5h" | "day" | "week" | "cycle";
export interface UsageWindow {
  window: UsageWindowKey;
  status: "available" | "partial" | "unavailable";
  used_micros: number | null;
  held_micros: number | null;
  limit_micros: number | null;
  resets_at: string | null;
  reason?: string;
}
export interface UsageWindowSummary {
  as_of: string | null;
  windows: UsageWindow[];
}

const WINDOW_KEYS: UsageWindowKey[] = ["5h", "day", "week", "cycle"];

function normalizeWindowUsage(raw: unknown): UsageWindowSummary {
  const unavailable = (window: UsageWindowKey): UsageWindow => ({
    window, status: "unavailable", used_micros: null, held_micros: null,
    limit_micros: null, resets_at: null, reason: "usage_data_unavailable",
  });
  if (!raw || typeof raw !== "object") return { as_of: null, windows: WINDOW_KEYS.map(unavailable) };
  const source = raw as { as_of?: unknown; windows?: unknown };
  const rows = Array.isArray(source.windows) ? source.windows : [];
  return {
    as_of: typeof source.as_of === "string" ? source.as_of : null,
    windows: WINDOW_KEYS.map((key) => {
      const row = rows.find((item) => item && typeof item === "object" && (item as { window?: unknown }).window === key) as Partial<UsageWindow> | undefined;
      if (!row || !["available", "partial", "unavailable"].includes(String(row.status))) return unavailable(key);
      const validMicros = (value: unknown): number | null => Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null;
      return {
        window: key,
        status: row.status as UsageWindow["status"],
        used_micros: validMicros(row.used_micros),
        held_micros: validMicros(row.held_micros),
        limit_micros: validMicros(row.limit_micros),
        resets_at: typeof row.resets_at === "string" && Number.isFinite(Date.parse(row.resets_at)) ? row.resets_at : null,
        ...(typeof row.reason === "string" ? { reason: row.reason } : {}),
      };
    }),
  };
}

export const CATEGORY_LABELS: Record<string, string> = {
  get models() { return st("words.use.models"); }, get compute() { return st("words.use.compute"); }, get workflows() { return st("words.use.workflows"); }, get phone() { return st("words.use.phone"); },
  get transcription() { return st("words.use.transcription"); }, get storage() { return st("words.use.storage"); }, get other() { return st("words.use.other"); },
};

export function formatCredits(credits: number, locale = "en-US"): string {
  const n = Number.isFinite(credits) ? Math.max(0, credits) : 0;
  const creditLabel = new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(Number(n.toFixed(4)));
  const usdLabel = new Intl.NumberFormat(locale, { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(n / 100);
  return `${creditLabel} credits (${usdLabel})`;
}

export function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

export function normalizeUsage(raw: unknown): UsageSummary {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<UsageSummary>;
  return {
    period: r.period ?? { from: "", to: "" },
    totals: { cost_credits: Number(r.totals?.cost_credits) || 0, events: Number(r.totals?.events) || 0,
      unpriced_events: Number(r.totals?.unpriced_events) || 0 },
    by_category: r.by_category ?? {},
    by_model: Array.isArray(r.by_model) ? r.by_model : [],
    by_day: r.by_day ?? {},
    by_payer_kind: r.by_payer_kind ?? {},
    by_payer_id: r.by_payer_id ?? {},
    by_project: r.by_project ?? {},
    by_chat: r.by_chat ?? {},
    truncated: r.truncated === true,
    window_usage: normalizeWindowUsage((raw as { window_usage?: unknown } | null)?.window_usage),
  };
}

/** Recent average charge per recorded run for the selected model, when the summary has data. */
export function recentAverageCreditsForModel(u: UsageSummary, modelId: string): number | null {
  const model = u.by_model.find((row) => row.model_id === modelId);
  if (!model || !Number.isFinite(model.cost_credits) || !Number.isFinite(model.events) || model.events < 1) return null;
  return model.cost_credits / model.events;
}

/** Estimate a typed prompt plus a standard 1,000-token response from the current model catalog. */
export function estimateRequestCreditsFromCatalog(inputCharacters: number, inputUsdPer1M: number, outputUsdPer1M: number,
  outputTokens = 1_000, margin = DEFAULT_MARGIN): number | null {
  if (!Number.isSafeInteger(inputCharacters) || inputCharacters < 0 || !Number.isFinite(inputUsdPer1M) || inputUsdPer1M < 0
    || !Number.isFinite(outputUsdPer1M) || outputUsdPer1M < 0 || !Number.isSafeInteger(outputTokens) || outputTokens < 0
    || !Number.isFinite(margin) || margin < 1 || margin > 10) return null;
  const inputTokens = Math.ceil(inputCharacters / 4);
  const chargeMicros = Math.ceil(((inputTokens * inputUsdPer1M + outputTokens * outputUsdPer1M) / 1_000_000) * margin * 1_000_000 - 1e-9);
  return Number.isSafeInteger(chargeMicros) && chargeMicros >= 0 ? chargeMicros / 10_000 : null;
}

export function isUsageEmpty(u: UsageSummary): boolean {
  return u.totals.events === 0 && u.totals.cost_credits === 0;
}

/** Export the same bounded Space summary shown on the page; text cells are escaped and formula guarded. */
export function usageSummaryCsv(u: UsageSummary): string {
  const cell = (value: string | number) => {
    let text = String(value);
    if (typeof value === "string" && /^[\s\t\r]*[=+@-]/.test(text)) text = `'${text}`;
    return `"${text.replaceAll('"', '""')}"`;
  };
  const rows: Array<Array<string | number>> = [
    ["section", "key", "events", "tokens", "cost_credits", "unpriced_events"],
    ["total", "all", u.totals.events, "", u.totals.cost_credits, u.totals.unpriced_events],
  ];
  for (const [key, value] of Object.entries(u.by_category)) rows.push(["category", key, value.events, "", value.cost_credits, value.unpriced_events]);
  for (const model of u.by_model) rows.push(["model", model.model_id, model.events, model.tokens, model.cost_credits, model.unpriced_events]);
  for (const [key, value] of Object.entries(u.by_project)) rows.push(["bot", key, value.events, "", value.cost_credits, value.unpriced_events]);
  for (const [key, value] of Object.entries(u.by_chat)) rows.push(["chat", key, value.events, "", value.cost_credits, value.unpriced_events]);
  for (const [key, value] of Object.entries(u.by_payer_kind)) rows.push(["payer_kind", key, value.events, "", value.cost_credits, value.unpriced_events]);
  for (const [key, value] of Object.entries(u.by_payer_id)) rows.push(["payer", key, value.events, "", value.cost_credits, value.unpriced_events]);
  for (const [day, credits] of Object.entries(u.by_day)) rows.push(["day", day, "", "", credits, ""]);
  return rows.map((row) => row.map(cell).join(",")).join("\r\n");
}

/** Category rows sorted by cost, each with a 0..1 share of the largest row for bar width. */
export function categoryBars(u: UsageSummary): Array<{ key: string; label: string; cost_credits: number; share: number }> {
  const rows = Object.entries(u.by_category).map(([key, v]) => ({ key, label: CATEGORY_LABELS[key] ?? key, cost_credits: v.cost_credits }));
  rows.sort((a, b) => b.cost_credits - a.cost_credits);
  const max = Math.max(1, ...rows.map((r) => r.cost_credits));
  return rows.map((r) => ({ ...r, share: r.cost_credits / max }));
}

/** Every day in the period (UTC), zero-filled, so the bar chart has a stable axis. */
export function dayBars(u: UsageSummary, from: Date, to: Date): Array<{ day: string; cost_credits: number; share: number }> {
  const days: string[] = [];
  for (let t = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()); t <= to.getTime() && days.length < 93; t += 86_400_000) days.push(new Date(t).toISOString().slice(0, 10));
  const max = Math.max(1, ...days.map((d) => u.by_day[d] ?? 0));
  return days.map((day) => ({ day, cost_credits: u.by_day[day] ?? 0, share: (u.by_day[day] ?? 0) / max }));
}

export type UsagePeriod = "month" | "30d";

export function periodRange(period: UsagePeriod, now = new Date()): { from: string; to: string } {
  const to = new Date(now.getTime() + 60_000);
  const from = period === "month" ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)) : new Date(now.getTime() - 30 * 86_400_000);
  return { from: from.toISOString(), to: to.toISOString() };
}


/** A name for a usage row. Ids the viewer has no name for are shortened, never shown whole. */
export function usageRowName(kind: "Bot" | "Chat" | "Session" | "Account", id: string, names: ReadonlyMap<string, string>): string {
  const name = names.get(id)?.trim();
  if (name) return name;
  if ((kind === "Chat" || kind === "Session") && id.startsWith("subagent-")) return st("words.use.helperTask");
  const key = ({ Bot: "words.use.botId", Chat: "words.use.chatId", Session: "words.use.sessionId", Account: "words.use.accountId" } as const)[kind];
  return st(key, { id: id.slice(0, 8) });
}
