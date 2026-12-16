// D18.M2.3 (T0-7, T0-8): low-priority items batch into one digest per user and period; a repeated run for the
// same period produces the same digest id, so it writes nothing new.
import { describe, expect, it } from "vitest";
import { buildDigests, digestIdFor, periodKeyFor, type DigestItem } from "../../workers/notifications/src/digest";

const base = Date.parse("2026-12-16T12:00:00Z");
const items: DigestItem[] = Array.from({ length: 50 }, (_, i) => ({
  id: `evt-${i}`, userId: "user-1", kind: "run_failed", createdAt: new Date(base + i * 60_000),
}));

describe("D18.M2.3 digest batching", () => {
  it("T0-7: 50 low-priority items for one user make one daily digest with all 50 entries", () => {
    const digests = buildDigests(items, "daily", () => "America/Sao_Paulo");
    expect(digests).toHaveLength(1);
    expect(digests[0]?.items).toHaveLength(50);
    expect(digests[0]?.periodKey).toBe("2026-12-16");
  });

  it("T0-8: the digest id is stable for (user, period), so a second run for the same period is idempotent", () => {
    const first = buildDigests(items, "daily", () => "UTC");
    const second = buildDigests(items, "daily", () => "UTC");
    expect(second[0]?.digestId).toBe(first[0]?.digestId);
    expect(first[0]?.digestId).toBe(digestIdFor("user-1", "daily", "2026-12-16"));
  });

  it("de-duplicates repeated item ids so a retried batch does not double-count", () => {
    const digests = buildDigests([...items, ...items.slice(0, 5)], "daily", () => "UTC");
    expect(digests[0]?.items).toHaveLength(50);
  });

  it("uses the user's local date for the period, so 23:30 local is still today", () => {
    const late = { id: "late", userId: "user-2", kind: "run_failed", createdAt: new Date("2026-12-17T02:30:00Z") };
    expect(periodKeyFor(late.createdAt, "daily", "America/Sao_Paulo")).toBe("2026-12-16");
    expect(periodKeyFor(late.createdAt, "daily", "UTC")).toBe("2026-12-17");
  });
});
