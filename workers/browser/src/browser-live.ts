/**
 * D08b.M3.i Live view and take control (owner, 2026-12-20): the person who started a browser task
 * can watch its page in the canvas and take control of it, then hand it back.
 *
 * Each person's open browser sessions in one Space are listed in one BrowserLiveIndexDO
 * (`liveIndexName`). Entries hold the session's host-issued scope so the live routes can address the
 * exact BrowserSessionDO; the scope never leaves the browser worker. The public view carries only
 * what the canvas shows. Live view URLs are signed credentials: they are created on request for the
 * signed-in owner and are never stored here or sent to a model.
 */
import type { BrowserRuntimeScope } from "@naelao/agent-sdk";

export interface LiveSessionEntry {
  id: string;
  scope: BrowserRuntimeScope;
  url: string;
  title: string;
  engine: "kitesurf" | "chromium";
  control: "agent" | "user";
  updatedAt: number;
}

export interface LiveSessionView {
  id: string; url: string; title: string; engine: "kitesurf" | "chromium"; control: "agent" | "user";
  agent_id: string; run_id: string; updated_at: number; expires_at: number;
}

/** Sessions kept per person per Space; the newest win. */
export const LIVE_INDEX_LIMIT = 8;
/** How long a live view link may wait before its first connection (Cloudflare allows 1 min to 1 h). */
export const LIVE_VIEW_LINK_MS = 600_000;
/** While the person has control, the session's idle close waits this long (never past its scope). */
export const USER_CONTROL_IDLE_MS = 900_000;
/** While someone watches, the session stays open this long after the watch link opens. */
export const WATCH_IDLE_MS = 300_000;

export function liveIndexName(scope: Pick<BrowserRuntimeScope, "tenantId" | "spaceId" | "actorId">): string {
  return `live:${scope.tenantId}:${scope.spaceId}:${scope.actorId}`;
}

export function upsertLiveEntry(list: readonly LiveSessionEntry[], entry: LiveSessionEntry, now: number): LiveSessionEntry[] {
  return [entry, ...list.filter(item => item.id !== entry.id && item.scope.expiresAt > now)]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, LIVE_INDEX_LIMIT);
}

export function removeLiveEntry(list: readonly LiveSessionEntry[], id: string): LiveSessionEntry[] {
  return list.filter(item => item.id !== id);
}

export function visibleLiveEntries(list: readonly LiveSessionEntry[], now: number): LiveSessionView[] {
  return list.filter(item => item.scope.expiresAt > now).map(item => ({
    id: item.id, url: item.url, title: item.title, engine: item.engine, control: item.control,
    agent_id: item.scope.agentId, run_id: item.scope.runId, updated_at: item.updatedAt, expires_at: item.scope.expiresAt,
  }));
}

/** Only an https link from the provider is handed to the person's browser. */
export function safeLiveViewUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > 8_192) throw new Error("browser_live_view_unavailable");
  let parsed: URL;
  try { parsed = new URL(value); } catch { throw new Error("browser_live_view_unavailable"); }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new Error("browser_live_view_unavailable");
  return parsed.toString();
}

/** Agent operations wait while the person holds the page; viewing and closing still work. */
export function agentBlockedByUserControl(control: "agent" | "user" | undefined, method: string): boolean {
  return control === "user" && ["navigate", "observe", "act"].includes(method);
}
