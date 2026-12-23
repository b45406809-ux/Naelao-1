import { describe, expect, it } from "vitest";
import { categoryBars, dayBars, estimateRequestCreditsFromCatalog, formatCredits, formatTokens, isUsageEmpty, normalizeUsage, usageRowName,
  periodRange, recentAverageCreditsForModel, usageSummaryCsv } from "./usage-format";

describe("usage formatting", () => {
  it("shows credits and dollars", () => {
    expect(formatCredits(1250)).toBe("1,250 credits ($12.50)");
    expect(formatCredits(3.575)).toBe("3.575 credits ($0.03575)");
    expect(formatCredits(0.0001)).toBe("0.0001 credits ($0.000001)");
    expect(formatCredits(NaN)).toBe("0 credits ($0.00)");
    expect(formatTokens(1_500_000)).toBe("1.5M");
    expect(formatTokens(2500)).toBe("2.5K");
  });
  it("formats credits and USD with pt-BR and Arabic number conventions while retaining four credit decimals", () => {
    const credits = 1_234.5678;
    const ptBr = formatCredits(credits, "pt-BR");
    expect(ptBr).toContain("1.234,5678 credits");
    expect(ptBr).toContain(new Intl.NumberFormat("pt-BR", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(credits / 100));
    const arabic = formatCredits(credits, "ar-EG");
    expect(arabic).toContain("credits");
    expect(arabic).toMatch(/[٠-٩]/);
    expect(arabic).toContain(new Intl.NumberFormat("ar-EG", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(credits / 100));
  });
  it("treats empty or malformed responses as empty", () => {
    for (const raw of [undefined, null, {}, "x"]) expect(isUsageEmpty(normalizeUsage(raw))).toBe(true);
    expect(isUsageEmpty(normalizeUsage({ totals: { cost_credits: 3, events: 1 } }))).toBe(false);
  });
  it("normalizes detailed breakdowns and truncation state", () => {
    const usage = normalizeUsage({ by_project: { "bot-1": { cost_credits: 2, events: 1 } },
      by_chat: { "chat-1": { cost_credits: 2, events: 1 } }, by_payer_id: { "user-1": { cost_credits: 2, events: 1 } }, truncated: true });
    expect(usage.by_project["bot-1"]?.cost_credits).toBe(2);
    expect(usage.by_chat["chat-1"]?.events).toBe(1);
    expect(usage.by_payer_id["user-1"]?.cost_credits).toBe(2);
    expect(usage.truncated).toBe(true);
    expect(normalizeUsage({ truncated: "yes" }).truncated).toBe(false);
  });
  it("keeps window usage literal and marks absent or malformed sources unavailable", () => {
    const usage = normalizeUsage({ window_usage: { as_of: "2026-12-08T10:00:00Z", windows: [
      { window: "5h", status: "available", used_micros: 750_000, held_micros: 100_000, limit_micros: 1_000_000, resets_at: "2026-12-08T11:00:00Z" },
      { window: "day", status: "partial", used_micros: 900_000, held_micros: 0, limit_micros: null, resets_at: "2026-12-09T00:00:00Z" },
      { window: "cycle", status: "unavailable", used_micros: null, held_micros: null, limit_micros: null, resets_at: null, reason: "cycle_source_attribution_unavailable" },
    ] } });
    expect(usage.window_usage.windows).toEqual([
      { window: "5h", status: "available", used_micros: 750_000, held_micros: 100_000, limit_micros: 1_000_000, resets_at: "2026-12-08T11:00:00Z" },
      { window: "day", status: "partial", used_micros: 900_000, held_micros: 0, limit_micros: null, resets_at: "2026-12-09T00:00:00Z" },
      { window: "week", status: "unavailable", used_micros: null, held_micros: null, limit_micros: null, resets_at: null, reason: "usage_data_unavailable" },
      { window: "cycle", status: "unavailable", used_micros: null, held_micros: null, limit_micros: null, resets_at: null, reason: "cycle_source_attribution_unavailable" },
    ]);
    expect(normalizeUsage({}).window_usage.windows.every((row) => row.status === "unavailable" && row.used_micros === null)).toBe(true);
    expect(normalizeUsage({ window_usage: { windows: [{ window: "day", status: "available", used_micros: "10" }] } }).window_usage.windows[1]?.used_micros).toBeNull();
  });
  it("exports summary dimensions with CSV escaping and formula guards", () => {
    const usage = normalizeUsage({ totals: { cost_credits: 2, events: 1, unpriced_events: 0 },
      by_model: [{ model_id: '=HYPERLINK("x")', tokens: 12, cost_credits: 2, events: 1, unpriced_events: 0 }],
      by_project: { "bot,one": { cost_credits: 2, events: 1, unpriced_events: 0 } }, by_day: { "2026-12-08": 2 } });
    const csv = usageSummaryCsv(usage);
    expect(csv).toContain('"model","\'=HYPERLINK(""x"")","1","12","2","0"');
    expect(csv).toContain('"bot","bot,one","1","","2","0"');
    expect(csv).toContain('"day","2026-12-08","","","2",""');
    expect(csv).toContain("\r\n");
  });
  it("shows the selected model's recent average cost per recorded event", () => {
    const usage = normalizeUsage({ by_model: [
      { model_id: "m1", cost_credits: 30, events: 10 }, { model_id: "m2", cost_credits: 20, events: 2 },
    ] });
    expect(recentAverageCreditsForModel(usage, "m1")).toBe(3);
    expect(recentAverageCreditsForModel(usage, "m2")).toBe(10);
    expect(recentAverageCreditsForModel(usage, "m3")).toBeNull();
  });
  it("keeps the catalog estimate within 50 percent of 100 representative price fixtures", () => {
    for (let index = 0; index < 100; index++) {
      const inputTokens = 100 + ((index * 17) % 901);
      const outputTokens = 700 + ((index * 37) % 601);
      const estimate = estimateRequestCreditsFromCatalog(inputTokens * 4, 0.5, 8)!;
      const actualMicros = Math.ceil(((inputTokens * 0.5 + outputTokens * 8) / 1_000_000) * 1.15 * 1_000_000 - 1e-9);
      const actualCredits = actualMicros / 10_000;
      expect(Math.abs(estimate - actualCredits) / actualCredits).toBeLessThanOrEqual(0.5);
    }
    expect(estimateRequestCreditsFromCatalog(10, 2, 8)).toBeGreaterThan(0);
    expect(estimateRequestCreditsFromCatalog(-1, 2, 8)).toBeNull();
  });
  it("builds sorted category bars and zero-filled day bars", () => {
    const u = normalizeUsage({ totals: { cost_credits: 15, events: 3 }, by_category: { compute: { cost_credits: 5, events: 1 }, models: { cost_credits: 10, events: 2 } }, by_day: { "2026-11-02": 10 } });
    expect(categoryBars(u).map((r) => [r.label, r.share])).toEqual([["Models", 1], ["Compute", 0.5]]);
    const days = dayBars(u, new Date("2026-11-01T00:00:00Z"), new Date("2026-11-03T12:00:00Z"));
    expect(days.map((d) => d.cost_credits)).toEqual([0, 10, 0]);
  });
  it("computes period ranges", () => {
    const now = new Date("2026-11-15T10:00:00Z");
    expect(periodRange("month", now).from).toBe("2026-11-01T00:00:00.000Z");
    expect(periodRange("30d", now).from).toBe("2026-10-16T10:00:00.000Z");
  });
});

describe("usage row names", () => {
  it("shows the name when the viewer has one and never a whole id", () => {
    const names = new Map([["p1", "Sales bot"]]);
    expect(usageRowName("Bot", "p1", names)).toBe("Sales bot");
    expect(usageRowName("Chat", "9064bb04-d5d5-46e4", names)).toBe("Chat 9064bb04");
    expect(usageRowName("Chat", "subagent-c011:t1", names)).toBe("Helper task");
  });
});
