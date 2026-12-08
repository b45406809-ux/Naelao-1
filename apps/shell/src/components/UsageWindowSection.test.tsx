import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { normalizeUsage } from "@/lib/usage-format";
import { UsageWindowSection } from "./UsageWindowSection";

describe("UsageWindowSection", () => {
  it("renders real window counters, holds, limits and reset times with accessible labels", () => {
    const data = normalizeUsage({ window_usage: { as_of: "2026-12-08T10:00:00Z", windows: [
      { window: "5h", status: "available", used_micros: 750_000, held_micros: 100_000, limit_micros: 1_000_000, resets_at: "2026-12-08T11:00:00Z" },
      { window: "day", status: "partial", used_micros: 900_000, held_micros: 0, limit_micros: null, resets_at: "2026-12-09T00:00:00Z" },
      { window: "week", status: "available", used_micros: 500_000, held_micros: 50_000, limit_micros: 2_000_000, resets_at: "2026-12-10T08:00:00Z" },
      { window: "cycle", status: "unavailable", used_micros: null, held_micros: null, limit_micros: null, resets_at: null, reason: "cycle_source_attribution_unavailable" },
    ] } });
    const markup = renderToStaticMarkup(<UsageWindowSection windows={data.window_usage.windows} />);
    expect(markup).toContain("aria-label=\"5-hour window: 75 credits ($0.75) used out of 100 credits ($1.00)\"");
    expect(markup).toContain("Active holds: 10 credits ($0.10) (included in used total)");
    expect(markup).toContain("Allowance limit unavailable; no percentage shown.");
    expect(markup).toContain("Next usage expiry or reset: Dec 8, 2026, 11:00 AM UTC.");
    expect(markup).toContain("Cycle usage is unavailable because allowance and top-up sources cannot yet be separated.");
    expect(markup).not.toContain("NaN");
  });

  it("renders an unavailable state without substituting zero values", () => {
    const data = normalizeUsage({});
    const markup = renderToStaticMarkup(<UsageWindowSection windows={data.window_usage.windows} />);
    expect(markup).toContain("Usage data is unavailable for this window.");
    expect(markup).not.toContain("0 credits");
    expect(markup).not.toContain("<progress");
  });
});
