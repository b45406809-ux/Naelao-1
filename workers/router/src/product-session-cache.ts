/**
 * Short-lived in-isolate cache of resolved Product end-user sessions.
 *
 * Every authenticated Product request used to pay 3-5 sequential D1 round trips plus a spaces-worker
 * verification (measured ~2-3 s wall in production, ~6 ms CPU) before it was even proxied. A page load or the
 * shell's polling fires many requests with the same token at once, so the resolution is shared:
 *   - in-flight resolutions are de-duplicated (concurrent requests await the same promise), but only for
 *     PRODUCT_SESSION_SHARED_WAIT_MS: the Workers runtime stops a cancelled request's I/O, so the shared
 *     promise of a request the client dropped may never settle;
 *   - successful resolutions are reused for PRODUCT_SESSION_CACHE_TTL_MS.
 *
 * Revocation semantics: only a positive, fully-verified outcome is cached, never a failure, an
 * unavailable status or an erasure-unknown result. Logout, suspension, security-generation bumps and
 * erasure therefore take effect within the TTL (same bound class as the 2 s tenant-status cache and the
 * 5 s token-version cache in this worker). A logout that passes through this isolate evicts the entry
 * immediately. The cache key binds the SHA-256 of the token to the product path id and claimed end
 * user, so a token can never be reused for another user or product.
 */
export const PRODUCT_SESSION_CACHE_TTL_MS = 3_000;
export const PRODUCT_SESSION_CACHE_MAX = 1_000;
export const PRODUCT_SESSION_SHARED_WAIT_MS = 3_000;

export interface CachedProductSession<T> {
  value: T;
  expiresAt: number;
}

const resolved = new Map<string, CachedProductSession<unknown>>();
const inflight = new Map<string, Promise<unknown>>();

export async function productSessionCacheKey(productId: string, endUserId: string, token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${productId}\u0000${endUserId}\u0000${hex}`;
}

/**
 * Resolve through the cache. `cacheable` decides whether an outcome may be reused after the callers
 * already waiting on it are answered: only a fully verified, non-erased session qualifies; invalid
 * sessions, unavailable status and erasure are always re-resolved.
 */
export async function resolveProductSessionCached<T>(
  key: string,
  resolve: () => Promise<T>,
  cacheable: (value: T) => boolean,
  now: () => number = Date.now,
): Promise<T> {
  const hit = resolved.get(key);
  if (hit) {
    if (hit.expiresAt > now()) return hit.value as T;
    resolved.delete(key);
  }
  const pending = inflight.get(key);
  if (pending) {
    // The timer also keeps the runtime from failing this request as hung while it waits on another's I/O.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const shared = await Promise.race([
      pending.then((value) => ({ value: value as T }), () => undefined),
      new Promise<undefined>((done) => { timer = setTimeout(done, PRODUCT_SESSION_SHARED_WAIT_MS); }),
    ]);
    if (timer !== null) clearTimeout(timer);
    // No answer, or a failure that may only be the other request's: resolve for this request instead.
    if (shared) return shared.value;
    if (inflight.get(key) === pending) inflight.delete(key);
    return resolveProductSessionCached(key, resolve, cacheable, now);
  }

  const own: { promise?: Promise<T> } = {};
  const promise: Promise<T> = (async () => {
    try {
      const value = await resolve();
      if (cacheable(value)) {
        if (resolved.size >= PRODUCT_SESSION_CACHE_MAX) {
          const oldest = resolved.keys().next().value;
          if (oldest !== undefined) resolved.delete(oldest);
        }
        resolved.set(key, { value, expiresAt: now() + PRODUCT_SESSION_CACHE_TTL_MS });
      }
      return value;
    } finally {
      if (inflight.get(key) === own.promise) inflight.delete(key);
    }
  })();
  own.promise = promise;
  inflight.set(key, promise);
  return promise;
}

/** Evict every cached session for this token (called on logout so this isolate stops honoring it at once). */
export async function evictProductSessionToken(token: string): Promise<void> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  for (const key of [...resolved.keys()]) if (key.endsWith(`\u0000${hex}`)) resolved.delete(key);
}

export function clearProductSessionCacheForTests(): void {
  resolved.clear();
  inflight.clear();
}
