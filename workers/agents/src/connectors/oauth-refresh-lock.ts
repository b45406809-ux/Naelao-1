/**
 * D11.8.9: one refresh at a time per connection, across isolates. A provider that rotates the refresh token on use
 * invalidates the old one, so a second refresh with it would break the connection. The claim is a D1 row; whoever
 * loses it takes the tokens the winner stored.
 */
export interface StoredTokens { access_token: string; refresh_token?: string; expires_at?: number }

const FRESH_MS = 60_000, STALE_CLAIM_SECONDS = 60, PROVIDER = "oauth-refresh";

export async function refreshOnce(input: {
  db: D1Database;
  /** Names the connection and the refresh token being spent; never the token itself. */
  key: string;
  readStored: () => Promise<StoredTokens | undefined>;
  /** The refresh token the caller holds; a different stored one means it was already renewed. */
  spending: string;
  /** Calls the provider and stores what it returns. */
  refresh: () => Promise<Response>;
  pause?: (ms: number) => Promise<unknown>;
}): Promise<Response> {
  const { db, key, readStored, spending, refresh, pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms)) } = input;
  let waited = false;
  // A provider that keeps the same refresh token shows no change, so after waiting a fresh expiry is enough.
  const newer = async () => {
    const stored = await readStored().catch(() => undefined);
    return stored?.expires_at && stored.expires_at > Date.now() + FRESH_MS && (waited || (stored.refresh_token && stored.refresh_token !== spending))
      ? Response.json({ access_token: stored.access_token, expires_at: stored.expires_at }) : undefined;
  };
  const claim = async () => ((await db.prepare("INSERT OR IGNORE INTO processed_webhook_events (provider, event_id, event_type) VALUES (?, ?, 'lock')")
    .bind(PROVIDER, key).run()).meta?.changes ?? 0) > 0;
  const release = () => db.prepare("DELETE FROM processed_webhook_events WHERE provider = ? AND event_id = ?").bind(PROVIDER, key).run();

  // A holder that died must not block the connection for good.
  await db.prepare("DELETE FROM processed_webhook_events WHERE provider = ? AND event_id = ? AND processed_at < datetime('now', ?)")
    .bind(PROVIDER, key, `-${STALE_CLAIM_SECONDS} seconds`).run();
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const done = await newer();
    if (done) return done;
    if (await claim()) {
      try {
        // Another holder may have finished between the look and the claim.
        return await newer() ?? await refresh();
      } finally { await release(); }
    }
    waited = true;
    await pause(500);
  }
  return Response.json({ error_code: "refresh_busy" }, { status: 503 });
}
