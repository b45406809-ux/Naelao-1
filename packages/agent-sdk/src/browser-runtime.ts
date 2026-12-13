/** Browser observations are untrusted evidence, never task permissions. */
export type BrowserRuntimeEngine = "kitesurf" | "chromium";
export type BrowserActionKind = "click" | "type" | "select" | "scroll" | "press";
export type BrowserKey = "Enter" | "Tab" | "Escape";
export interface BrowserRuntimeScope {
  tenantId: string; spaceId: string; projectId?: string; actorId: string; agentId: string;
  runId: string; sessionId: string; expiresAt: number;
  authorizedOrigins: readonly string[]; authorizedActions: readonly BrowserActionKind[];
  /** Host-authorized reusable website account; never an ambient Space credential. */
  connectionId?: string;
  maxTier: 4 | 5 | 6;
}
export interface BrowserObservedElement {
  handle: string; role: string; name: string; frameId: string;
  enabled: boolean; permittedActions: readonly BrowserActionKind[];
}
export interface BrowserObservation {
  schema: 1; sessionId: string; revision: string; engine: BrowserRuntimeEngine;
  url: string; title: string; text: string; elements: readonly BrowserObservedElement[];
  untrusted: true; capturedAt: number; expiresAt: number;
  screenshot?: { path: string; mimeType: "image/png"; bytes: number; sha256: string };
  /** Which page of the page text `text` holds; pages are BROWSER_TEXT_PAGE_CHARS long. */
  textPage?: { page: number; pages: number };
  features: { interactive: boolean; pixelAccurate: boolean; persistentLogin: boolean };
}
export interface BrowserScopedAction {
  actionId: string; observationRevision: string; type: BrowserActionKind;
  handle?: string; text?: string; value?: string; x?: number; y?: number;
  key?: BrowserKey;
}
export function validateBrowserScope(scope: BrowserRuntimeScope, now = Date.now()): void {
  const token = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
  if (!scope || ![scope.tenantId, scope.spaceId, scope.actorId, scope.agentId, scope.runId, scope.sessionId, ...(scope.projectId ? [scope.projectId] : [])].every((id) => typeof id === "string" && token.test(id))) throw new Error("browser_scope_invalid");
  if (scope.connectionId !== undefined && !token.test(scope.connectionId)) throw new Error("browser_connection_invalid");
  if (scope.actorId === "system" || !Number.isSafeInteger(scope.expiresAt) || scope.expiresAt <= now || scope.expiresAt > now + 3600_000) throw new Error("browser_scope_expired");
  if (![4, 5, 6].includes(scope.maxTier) || !Array.isArray(scope.authorizedOrigins) || scope.authorizedOrigins.length < 1 || scope.authorizedOrigins.length > 16) throw new Error("browser_grant_invalid");
  for (const origin of scope.authorizedOrigins) { const url = new URL(origin); if (!["https:", "http:"].includes(url.protocol) || url.origin !== origin || url.username || url.password) throw new Error("browser_origin_invalid"); }
  if (!Array.isArray(scope.authorizedActions) || scope.authorizedActions.some((action) => !["click", "type", "select", "scroll", "press"].includes(action))) throw new Error("browser_action_grant_invalid");
}
export function assertBrowserUrl(scope: BrowserRuntimeScope, url: string): void {
  const destination = new URL(url);
  if (!["http:", "https:"].includes(destination.protocol) || !scope.authorizedOrigins.includes(destination.origin) || destination.username || destination.password) throw new Error("browser_origin_not_authorized");
}
/** Analytics and ad hosts the agent never needs. Requests to them are dropped silently and do not
 * count toward the page's request cap (master spec D08b.8 item 6). Matching is by host suffix. */
export const BROWSER_TRACKER_HOSTS: readonly string[] = [
  "google-analytics.com", "googletagmanager.com", "doubleclick.net", "googlesyndication.com", "googleadservices.com",
  "facebook.net", "hotjar.com", "segment.io", "segment.com", "mixpanel.com", "amplitude.com", "scorecardresearch.com",
  "quantserve.com", "bat.bing.com", "clarity.ms", "ads-twitter.com", "analytics.tiktok.com", "criteo.com", "taboola.com", "outbrain.com",
];
export function isBrowserTrackerUrl(url: string): boolean {
  let host: string;
  try { host = new URL(url).hostname.toLowerCase().replace(/\.$/, ""); } catch { return false; }
  return BROWSER_TRACKER_HOSTS.some((tracker) => host === tracker || host.endsWith("." + tracker));
}
/** Characters of page text per observation page (master spec D08b.7 item 2 ruling). */
export const BROWSER_TEXT_PAGE_CHARS = 4_000;
/** Most text pages one observation can address; longer pages are cut at this bound. */
export const BROWSER_MAX_TEXT_PAGES = 50;
/** Split page text into one bounded page. Pages are 1-based; an out-of-range page is refused. */
export function browserTextPage(text: string, page = 1): { text: string; page: number; pages: number } {
  if (!Number.isSafeInteger(page) || page < 1 || page > BROWSER_MAX_TEXT_PAGES) throw new Error("browser_text_page_invalid");
  const points = Array.from(text).slice(0, BROWSER_TEXT_PAGE_CHARS * BROWSER_MAX_TEXT_PAGES);
  const pages = Math.max(1, Math.ceil(points.length / BROWSER_TEXT_PAGE_CHARS));
  if (page > pages) throw new Error("browser_text_page_invalid");
  return { text: points.slice((page - 1) * BROWSER_TEXT_PAGE_CHARS, page * BROWSER_TEXT_PAGE_CHARS).join(""), page, pages };
}
/** First-party resources a single observation may load (frames, assets and redirects). */
export const BROWSER_MAX_SUBREQUESTS = 400;
/** Fast, deterministic gate for each intercepted frame/resource before DNS-backed SSRF validation. */
export function browserSubrequestAllowed(scope: BrowserRuntimeScope, url: string, requestNumber: number, maxRequests = BROWSER_MAX_SUBREQUESTS): boolean {
  if (!Number.isSafeInteger(requestNumber) || requestNumber < 1 || requestNumber > maxRequests) return false;
  try { assertBrowserUrl(scope, url); return true; }
  catch { return false; }
}
export function assertBrowserAction(scope: BrowserRuntimeScope, observation: BrowserObservation, action: BrowserScopedAction, now = Date.now()): BrowserObservedElement | undefined {
  validateBrowserScope(scope, now);
  if (observation.schema !== 1 || observation.untrusted !== true || observation.sessionId !== scope.sessionId || !Number.isSafeInteger(observation.expiresAt) || observation.expiresAt <= now || action.observationRevision !== observation.revision) throw new Error("browser_observation_stale");
  if (typeof action.actionId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(action.actionId) || !scope.authorizedActions.includes(action.type)) throw new Error("browser_action_not_authorized");
  assertBrowserUrl(scope, observation.url);
  if (action.type === "press") {
    if (!(action.key === "Enter" || action.key === "Tab" || action.key === "Escape")) throw new Error("browser_key_not_allowed");
    return undefined;
  }
  if (action.type === "scroll") { if (![action.x ?? 0, action.y ?? 0].every((coordinate) => Number.isFinite(coordinate) && Math.abs(coordinate) <= 2000)) throw new Error("browser_scroll_limit"); return undefined; }
  const element = observation.elements.find((candidate) => candidate.handle === action.handle);
  if (!element || !element.enabled || !element.permittedActions.includes(action.type)) throw new Error("browser_handle_not_authorized");
  if (action.type === "type" && (typeof action.text !== "string" || action.text.length > 8192)) throw new Error("browser_type_limit");
  if (action.type === "select" && (typeof action.value !== "string" || action.value.length > 1024)) throw new Error("browser_select_limit");
  return element;
}
export function browserEngineFor(scope: BrowserRuntimeScope, needs: { visual?: boolean; webgl?: boolean; persistentLogin?: boolean }): { engine: BrowserRuntimeEngine; reason?: string } {
  const reason = needs.visual ? "pixel_accuracy_required" : needs.webgl ? "webgl_required" : needs.persistentLogin ? "persistent_authenticated_session" : undefined;
  if (reason && scope.maxTier < 5) throw new Error("browser_escalation_exceeds_ceiling");
  return { engine: reason ? "chromium" : "kitesurf", ...(reason ? { reason } : {}) };
}

export type ExecutionRung = "R0" | "R1" | "R2" | "R3" | "R4";
export type ExecutionContainerSize = "standard-1" | "standard-2" | "standard-3" | "standard-4";

export interface ExecutionCapabilities {
  /** Rendered read-only page/DOM; plain fetch/search needs no special capability. */
  read?: boolean;
  interact?: boolean;
  visual?: boolean;
  login?: boolean;
  files?: boolean;
  terminal?: boolean;
  gui?: boolean;
  takeover?: boolean;
  computer_use?: boolean;
  /** Explicit minimum container class; this is not a budget or grant. */
  size?: ExecutionContainerSize;
}

export interface ExecutionRungContext {
  /** Ceiling from the caller's authorization, not the requested capabilities. */
  maxRung: ExecutionRung;
  /** Granted container size ceiling; omit when no container is authorized. */
  maxContainerSize?: ExecutionContainerSize;
}

const executionRungs = ["R0", "R1", "R2", "R3", "R4"] as const;
const executionSizes = ["standard-1", "standard-2", "standard-3", "standard-4"] as const;

/**
 * Choose once, at session open (Execution Ladder §2). This pure decision neither starts
 * anything nor authorizes a session. A denied browser rung never falls through to a container.
 */
export function executionRungFor(
  capabilities: ExecutionCapabilities,
  context: ExecutionRungContext,
): { rung: ExecutionRung; size: ExecutionContainerSize | null; reason: string } {
  const { computer_use, takeover, gui, files, terminal, login, interact, visual, read, size } = capabilities;
  const browserNeeded = read || login || interact || visual;
  const [rung, reason]: [ExecutionRung, string] =
    computer_use ? ["R4", "computer_use_required"] :
    takeover ? ["R4", "takeover_required"] :
    gui ? ["R4", "gui_required"] :
    browserNeeded && (terminal || files || size !== undefined) ? ["R4", "browser_with_container_required"] :
    terminal ? ["R3", "terminal_required"] :
    files ? ["R3", "files_required"] :
    size !== undefined ? ["R3", "container_size_required"] :
    login ? ["R2", "login_required"] :
    interact ? ["R2", "interaction_required"] :
    visual ? ["R2", "pixel_accuracy_required"] :
    read ? ["R1", "rendered_read_required"] :
    ["R0", "fetch_or_search_sufficient"];
  if (executionRungs.indexOf(rung) > executionRungs.indexOf(context.maxRung)) {
    throw new Error("execution_capability_unavailable");
  }
  if (rung !== "R3" && rung !== "R4") return { rung, size: null, reason };

  const maximum = context.maxContainerSize === undefined ? -1 : executionSizes.indexOf(context.maxContainerSize);
  const requested = size === undefined ? 0 : executionSizes.indexOf(size);
  const minimum = Math.max(requested, rung === "R4" ? 1 : 0);
  if (requested < 0 || minimum > maximum) throw new Error("execution_capability_unavailable");
  // Desktop prefers standard-3 but may use standard-2 when the plan permits only light desktop.
  const sized = Math.min(maximum, Math.max(minimum, rung === "R4" ? 2 : 0));
  const selected = executionSizes[sized];
  if (selected === undefined) throw new Error("execution_capability_unavailable");
  return { rung, size: selected, reason };
}
