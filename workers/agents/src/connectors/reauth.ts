/**
 * D11.M4.2: a connection whose sign-in the provider no longer accepts is marked, so its owner is shown "Reconnect"
 * instead of an app that says Connected and fails. The mark is cleared by the next successful sign-in or refresh.
 */
export interface ReauthStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

const keyFor = (tenantId: string, spaceId: string, platform: string) => `connector-reauth:${tenantId}:${spaceId}:${platform}`;

/** True only for the provider refusing the sign-in itself. An outage or a rate limit is not a reason to reconnect. */
export function signInRefused(error: unknown): boolean {
  return error instanceof Error && /\bfailed: (400|401)\b/.test(error.message);
}

export async function setReauth(store: ReauthStore | undefined, tenantId: string, spaceId: string, platform: string, needed: boolean): Promise<void> {
  if (!store) return;
  const key = keyFor(tenantId, spaceId, platform);
  await (needed ? store.put(key, new Date().toISOString()) : store.delete(key)).catch(() => undefined);
}

export async function platformsNeedingReauth(store: ReauthStore | undefined, tenantId: string, spaceId: string, platforms: string[]): Promise<Set<string>> {
  if (!store) return new Set();
  const marked = await Promise.all(platforms.map(async (platform) => (await store.get(keyFor(tenantId, spaceId, platform)).catch(() => null)) ? platform : null));
  return new Set(marked.filter((platform): platform is string => platform !== null));
}
