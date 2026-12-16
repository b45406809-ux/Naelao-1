// D02.W6 / D-045: one fetch helper keyed by Space for shell effects.
//
// A request belongs to the Space it was made for. Switching the active Space aborts every request
// still in flight for another Space, and a response that arrives after the switch is reported as
// "stale" and its body is never handed to the caller. Requests for the active Space are never
// aborted by a re-activation of that same Space.

export type SpaceFetchResult<T> =
  | { kind: "ok"; spaceId: string; data: T }
  | { kind: "stale"; spaceId: string }
  | { kind: "aborted"; spaceId: string }
  | { kind: "error"; spaceId: string; status: number; message: string };

export interface SpaceFetcher {
  /** Make `spaceId` the active Space. Aborts in-flight requests for every other Space. */
  activate(spaceId: string): void;
  activeSpaceId(): string | null;
  /** Fetch `path` on behalf of `spaceId`. Never rejects; the outcome is in `kind`. */
  request<T>(spaceId: string, path: string, signal?: AbortSignal, init?: RequestInit): Promise<SpaceFetchResult<T>>;
}

/** Request options that carry the end-user session, matching the shell's apiFetch headers. */
export function sessionRequestInit(session: { sessionToken: string; endUserId: string }, init: RequestInit = {}): RequestInit {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json");
  if (session.sessionToken !== "cookie") headers.set("Authorization", `Bearer ${session.sessionToken}`);
  headers.set("x-naelao-end-user-id", session.endUserId);
  return { ...init, headers, ...(session.sessionToken === "cookie" ? { credentials: "include" as const } : {}) };
}

export function createSpaceFetcher(options: { fetch?: typeof fetch } = {}): SpaceFetcher {
  const doFetch = options.fetch ?? ((input: string, init?: RequestInit) => globalThis.fetch(input, init));
  let active: string | null = null;
  const inFlight = new Map<string, Set<AbortController>>();

  function activate(spaceId: string): void {
    if (spaceId === active) return;
    active = spaceId;
    for (const [key, controllers] of inFlight) {
      if (key === spaceId) continue;
      for (const controller of controllers) controller.abort(new DOMException("Active Space changed", "AbortError"));
      inFlight.delete(key);
    }
  }

  async function request<T>(spaceId: string, path: string, signal?: AbortSignal, init: RequestInit = {}): Promise<SpaceFetchResult<T>> {
    if (active === null) activate(spaceId);
    if (signal?.aborted) return { kind: "aborted", spaceId };

    const controller = new AbortController();
    const onCallerAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", onCallerAbort, { once: true });
    let set = inFlight.get(spaceId);
    if (!set) {
      set = new Set();
      inFlight.set(spaceId, set);
    }
    set.add(controller);

    try {
      const response = await doFetch(path, { ...init, signal: controller.signal });
      if (active !== spaceId) return { kind: "stale", spaceId };
      if (controller.signal.aborted) return { kind: "aborted", spaceId };
      if (!response.ok) {
        return { kind: "error", spaceId, status: response.status, message: `Request failed (${response.status})` };
      }
      const data = (await response.json()) as T;
      if (active !== spaceId) return { kind: "stale", spaceId };
      return { kind: "ok", spaceId, data };
    } catch {
      if (controller.signal.aborted) return { kind: "aborted", spaceId };
      if (active !== spaceId) return { kind: "stale", spaceId };
      return { kind: "error", spaceId, status: 0, message: "Couldn't reach the server." };
    } finally {
      set.delete(controller);
      if (set.size === 0 && inFlight.get(spaceId) === set) inFlight.delete(spaceId);
      signal?.removeEventListener("abort", onCallerAbort);
    }
  }

  return { activate, activeSpaceId: () => active, request };
}
