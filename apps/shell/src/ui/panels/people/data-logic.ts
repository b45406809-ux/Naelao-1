import type { ProductUserMicroAppArchiveSnapshot } from "@/lib/api";

export const total = (counts: Record<string, number> | null | undefined) => Object.values(counts ?? {}).reduce((sum, value) => sum + value, 0);

/** Reads someone's own data file. Only their app data of this Space comes back; the rest is counted, never sent. */
export function readMyFile(text: string, userId: string, spaceId: string): { apps: ProductUserMicroAppArchiveSnapshot[]; ignored: number } {
  let value: unknown;
  try { value = JSON.parse(text); } catch { value = null; }
  const file = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const profile = file.profile as { end_user_id?: unknown } | null | undefined;
  if (file.export_version !== "3" || !Array.isArray(file.micro_app_archives)) throw new Error("This is not a Naelao data file. Pick the one you downloaded here.");
  if (profile?.end_user_id !== userId) throw new Error("This file belongs to another account. Pick one you downloaded with this account.");
  const all: unknown[] = file.micro_app_archives;
  const apps = all.filter((item): item is ProductUserMicroAppArchiveSnapshot => {
    const scope = (item as { scope?: { userId?: unknown; spaceId?: unknown } } | null)?.scope;
    return scope?.userId === userId && scope.spaceId === spaceId;
  });
  return { apps, ignored: all.length - apps.length };
}
