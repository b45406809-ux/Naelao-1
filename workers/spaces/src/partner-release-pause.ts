/**
 * The emergency pause (master spec Part 33): the Naelao team stops a harmful partner release in every Space at once.
 * Every extension page and data table lives behind MicroAppDO, which asks here on each request, so nothing has to be
 * pushed to the Spaces that installed it and nothing of theirs is deleted.
 */
export interface ReleaseIdentity { extensionId: string; version: string; artifactSha256: string }

export async function releasePaused(db: D1Database, release: ReleaseIdentity): Promise<boolean> {
  return !!await db.prepare(`SELECT 1 AS paused FROM partner_releases
    WHERE extension_id=? AND version=? AND artifact_sha256=? AND paused_at IS NOT NULL`)
    .bind(release.extensionId, release.version, release.artifactSha256).first();
}

export const PAUSED_ERROR = "extension_release_paused";
export const PAUSED_MESSAGE = "Naelao paused this add-on to keep you safe. Your data is kept.";

export function pausedPage(): Response {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>Paused</title><style>body{font-family:system-ui,sans-serif;margin:0;padding:24px;line-height:1.5}</style></head><body><h1>Paused</h1><p>${PAUSED_MESSAGE}</p></body></html>`, { headers: {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'self'",
    "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "private, no-store",
  } });
}
