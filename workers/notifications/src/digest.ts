// D18.M2.3 digest. Low-priority items for one user are folded into one digest per (user, period). The
// digest id is derived from the user and the period, so a retried batch writes the same row and a second
// run for the same period is a no-op (T0-8).
import { wallClock } from "./quiet-hours.js";

export type DigestPeriod = "hourly" | "daily";

export interface DigestItem {
  id: string;
  userId: string;
  kind: string;
  createdAt: Date;
}

export interface Digest {
  digestId: string;
  userId: string;
  periodKey: string;
  items: DigestItem[];
}

/** Period key in the user's local time zone: "2026-12-16T09" (hourly) or "2026-12-16" (daily). */
export function periodKeyFor(instant: Date, period: DigestPeriod, timeZone: string): string {
  const w = wallClock(instant, timeZone);
  const date = `${w.year}-${String(w.month).padStart(2, "0")}-${String(w.day).padStart(2, "0")}`;
  return period === "hourly" ? `${date}T${String(w.hour).padStart(2, "0")}` : date;
}

export function digestIdFor(userId: string, period: DigestPeriod, periodKey: string): string {
  return `digest:${period}:${userId}:${periodKey}`;
}

/** Groups items into one digest per (user, period). Items are kept in creation order and de-duplicated by id. */
export function buildDigests(items: readonly DigestItem[], period: DigestPeriod, timeZoneByUser: (userId: string) => string): Digest[] {
  const byDigest = new Map<string, Digest>();
  const seen = new Set<string>();
  const ordered = [...items].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  for (const item of ordered) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const periodKey = periodKeyFor(item.createdAt, period, timeZoneByUser(item.userId));
    const digestId = digestIdFor(item.userId, period, periodKey);
    const digest = byDigest.get(digestId) ?? { digestId, userId: item.userId, periodKey, items: [] };
    digest.items.push(item);
    byDigest.set(digestId, digest);
  }
  return [...byDigest.values()];
}
