import { describe, expect, it } from "vitest";
import { briefCandidates } from "./LiveBriefCard";

describe("briefCandidates", () => {
  it("puts the newest visible file first and skips hidden paths", () => {
    const files = [
      { path: "old.md", size: 1, uploaded: "2026-12-01T08:00:00Z" },
      { path: ".naelao/state.json", size: 1, uploaded: "2026-12-06T08:00:00Z" },
      { path: "briefs/morning.md", size: 1, uploaded: "2026-12-05T08:00:00Z" },
    ];
    expect(briefCandidates(files).map((file) => file.path)).toEqual([
      "briefs/morning.md",
      "old.md",
    ]);
  });
});
