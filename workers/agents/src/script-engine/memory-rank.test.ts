import { describe, expect, it } from "vitest";
import { memoryRankScore, rankMemoryResults } from "./project-memory-client.js";
import type { MemoryRecallResult } from "./types.js";

// D05.8.11: final rank = relevance x freshness x trust, one scale for every layer. A stale fact
// with full trust but no relevance must never outrank a relevant note.
const NOW = Date.UTC(2026, 11, 16);

describe("calibrated merge and rank", () => {
  it("never ranks a stale irrelevant fact above a relevant note", () => {
    const staleFact: MemoryRecallResult = {
      id: "stale", layer: "structured_fact", text: "office parking level 3", score: 1,
      relevance_score: 0.2, source_updated_at: new Date(NOW - 3 * 365 * 86_400_000).toISOString(),
    };
    const note: MemoryRecallResult = { id: "note", layer: "episodic", text: "moved the launch to March", score: 0.95, relevance_score: 0.95 };
    const ranked = rankMemoryResults([staleFact, note], NOW);
    expect(ranked.map((row) => row.id)).toEqual(["note", "stale"]);
  });

  it("keeps every factor inside [0, 1]", () => {
    const score = memoryRankScore({ id: "x", layer: "semantic", text: "t", score: 3, relevance_score: 7 }, NOW);
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThanOrEqual(1);
  });

  it("dedupes by normalised text, keeping the higher-ranked copy", () => {
    const low: MemoryRecallResult = { id: "a", layer: "episodic", text: "Launch  Date", score: 0.4, relevance_score: 0.4 };
    const high: MemoryRecallResult = { id: "b", layer: "semantic", text: "launch date", score: 0.9, relevance_score: 0.9 };
    const ranked = rankMemoryResults([low, high], NOW);
    expect(ranked.map((row) => row.id)).toEqual(["b"]);
  });
});
