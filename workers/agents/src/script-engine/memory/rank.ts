import type { MemoryRecallResult } from "../types.js";

const FRESHNESS_HALF_LIFE_DAYS = 180;

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

/**
 * D05.8.11: one calibrated rank for every layer, final = relevance x freshness x trust, each in
 * [0, 1]. Freshness never drops below 0.9, so it only breaks near-ties. Trust applies to structured
 * facts; other layers carry no separate trust, and episodic importance is their relevance proxy.
 */
export function memoryRankScore(row: MemoryRecallResult, now: number = Date.now()): number {
  const relevance = clamp01(row.relevance_score ?? row.score);
  const trust = row.layer === "structured_fact" ? clamp01(row.score) : 1;
  const updated = row.source_updated_at ? Date.parse(row.source_updated_at) : NaN;
  const ageDays = Number.isFinite(updated) ? Math.max(0, (now - updated) / 86_400_000) : 0;
  const freshness = 0.9 + 0.1 * Math.pow(0.5, ageDays / FRESHNESS_HALF_LIFE_DAYS);
  return relevance * freshness * trust;
}

/** Dedupe by normalised text (keeping the best copy) and sort by calibrated rank, best first. */
export function rankMemoryResults(rows: MemoryRecallResult[], now: number = Date.now()): MemoryRecallResult[] {
  const best = new Map<string, { row: MemoryRecallResult; rank: number }>();
  for (const row of rows) {
    const key = row.text.toLowerCase().replace(/\s+/g, " ").trim();
    const rank = memoryRankScore(row, now);
    const prior = best.get(key);
    if (!prior || rank > prior.rank) best.set(key, { row, rank });
  }
  return [...best.values()].sort((a, b) => b.rank - a.rank).map((entry) => entry.row);
}
