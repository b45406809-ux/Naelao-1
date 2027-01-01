import type { BrowserObservation, BrowserRuntimeScope, BrowserScopedAction } from "@naelao/agent-sdk";

export interface BrowserActionRecord {
  digest: string; status: "prepared" | "committed" | "indeterminate"; result?: BrowserObservation;
}
export interface BrowserSessionRecord {
  scope: BrowserRuntimeScope; status: "open" | "closed"; providerSessionId?: string;
  engine: "kitesurf" | "chromium"; url: string; observation?: BrowserObservation;
  sensitiveNavigation?: boolean;
  cookies?: unknown[]; actions: number; screenshots: string[]; lastUsedAt: number;
  /** When the provider session that is still running was started, for charging its time. */
  openedAt?: number;
  /** D10.M11.9: the account whose plan cap this session counts against, fixed when the session starts. */
  planSlot?: { account: string; limit: number };
  /** The newest screenshot's metadata. A later observation without a screenshot replaces
   *  `observation`, and browser.see path=latest then found nothing (staging, 2026-12-20). */
  lastScreenshot?: NonNullable<BrowserObservation["screenshot"]>;
  /** D08b.M3.i: set while the person who started the task has taken control in the live view. */
  control?: { holder: "user"; since: number };
}
/** Existing interactive sessions stay on Chromium; never silently downgrade authenticated state. */
export function selectBrowserEngineForSession(current: BrowserSessionRecord["engine"] | undefined, requested: BrowserSessionRecord["engine"]): BrowserSessionRecord["engine"] {
  return current === "chromium" ? "chromium" : requested;
}
export interface BrowserStateStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  transaction<T>(callback: (storage: Pick<BrowserStateStorage, "get" | "put">) => Promise<T>): Promise<T>;
}
const SESSION_RECORD = "browser-session";

export async function browserSessionId(scope: BrowserRuntimeScope): Promise<string> {
  const owner = [scope.tenantId, scope.spaceId, scope.projectId ?? "", scope.actorId, scope.agentId, scope.runId, scope.sessionId];
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(owner))))]
    .map(byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Persist only identifiers needed to reconstruct exact Durable Object owner keys. */
export function browserErasureScope(scope: BrowserRuntimeScope): BrowserRuntimeScope {
  return {
    tenantId: scope.tenantId, spaceId: scope.spaceId, ...(scope.projectId ? { projectId: scope.projectId } : {}),
    actorId: scope.actorId, agentId: scope.agentId, runId: scope.runId, sessionId: scope.sessionId,
    expiresAt: scope.expiresAt, authorizedOrigins: ["https://erasure.invalid"], authorizedActions: [],
    ...(scope.connectionId ? { connectionId: scope.connectionId } : {}), maxTier: 4,
  };
}

export function browserScreenshotPath(scope: BrowserRuntimeScope, revision: string): string {
  return ".perception/" + [scope.tenantId, scope.spaceId, scope.runId, scope.sessionId].map(encodeURIComponent).join("/") + "/" + encodeURIComponent(revision) + ".png";
}
export function browserActionLimitReached(actionCount: number, limit = 32): boolean {
  return actionCount >= limit;
}

/** Persist the R2 cleanup intent before uploading so a DO restart cannot orphan an image. */
export async function uploadScreenshotWithCleanupIntent(
  storage: BrowserStateStorage,
  record: BrowserSessionRecord,
  path: string,
  upload: () => Promise<unknown>,
  remove: () => Promise<void>,
): Promise<void> {
  await storage.transaction(async transaction => {
    const current = await transaction.get<BrowserSessionRecord>(SESSION_RECORD);
    if (!current || current.status !== "open" || !sameBrowserOwner(current.scope, record.scope)) {
      throw new Error("browser_session_closed");
    }
    const screenshots = [...current.screenshots, path];
    await transaction.put(SESSION_RECORD, { ...current, screenshots });
    record.screenshots = screenshots;
  });
  try {
    await upload();
  } catch (error) {
    // Keep the original upload failure. If R2 cleanup also fails, the durable path
    // remains in the session record for its alarm to retry.
    await discardScreenshotWithCleanupIntent(storage, path, remove).catch(() => undefined);
    throw error;
  }
}

/** Delete a pending image, then remove its cleanup intent only when deletion succeeded. */
export async function discardScreenshotWithCleanupIntent(
  storage: BrowserStateStorage,
  path: string,
  remove: () => Promise<void>,
): Promise<void> {
  await remove();
  await storage.transaction(async transaction => {
    const current = await transaction.get<BrowserSessionRecord>(SESSION_RECORD);
    if (!current || current.status !== "open" || !current.screenshots.includes(path)) return;
    await transaction.put(SESSION_RECORD, {
      ...current,
      screenshots: current.screenshots.filter(item => item !== path),
    });
  });
}

export function sameBrowserOwner(a: BrowserRuntimeScope, b: BrowserRuntimeScope): boolean {
  return ["tenantId", "spaceId", "projectId", "actorId", "agentId", "runId", "sessionId", "connectionId"].every(key => a[key as keyof BrowserRuntimeScope] === b[key as keyof BrowserRuntimeScope]);
}
/** Prepared mutations never replay blindly after a lost response or runtime restart. */
export class BrowserActionJournal {
  constructor(private readonly storage: BrowserStateStorage) {}
  async claim(action: BrowserScopedAction): Promise<{ created: boolean; record: BrowserActionRecord }> {
    const bytes = new TextEncoder().encode(JSON.stringify(action));
    const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(byte => byte.toString(16).padStart(2, "0")).join("");
    return this.storage.transaction(async storage => {
      const key = "action:" + action.actionId;
      const existing = await storage.get<BrowserActionRecord>(key);
      if (existing) {
        if (existing.digest !== digest) throw new Error("browser_action_id_conflict");
        return { created: false, record: existing };
      }
      const record: BrowserActionRecord = { digest, status: "prepared" };
      await storage.put(key, record);
      return { created: true, record };
    });
  }
  async finish(id: string, result?: BrowserObservation): Promise<void> {
    await this.storage.transaction(async storage => {
      const key = "action:" + id, record = await storage.get<BrowserActionRecord>(key);
      if (!record || record.status === "committed") return;
      await storage.put(key, { ...record, status: result ? "committed" : "indeterminate", ...(result ? { result } : {}) });
    });
  }
}
