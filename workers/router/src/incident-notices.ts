// D21.7 / 11.G5: tell the Spaces whose admins asked about a new status incident update. In-app only. The Space
// keeps one notice per update (SpaceDO), so a repeat is harmless. Never throws: the operator's write is done.
import { mintInternalToken, signInternalRequest } from "@naelao/http";
import { createLogger } from "@naelao/logger";
import { traced } from "@naelao/tracing";
import type { IncidentUpdate } from "../../admin/src/incidents";

interface NoticeEnv { PLATFORM_DB: D1Database; PLATFORM_SECRET: string; SPACES_WORKER: Fetcher }

/** A Worker invocation has about 1,000 subrequests. */
const MAX_SPACES = 400;
const AT_ONCE = 10;

async function deliver(env: NoticeEnv, space: { tenant_id: string; space_id: string }, update: IncidentUpdate): Promise<boolean> {
  try {
    const request = new Request(`http://spaces-worker/internal/spaces/${encodeURIComponent(space.space_id)}/notifications`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": space.tenant_id, "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, space.tenant_id) },
      body: JSON.stringify({
        space_id: space.space_id, kind: "status_incident", severity: "warning", related_id: `status-incident:${update.id}`,
        title: update.title, body: `${update.state.charAt(0).toUpperCase()}${update.state.slice(1)}: ${update.message}`,
      }),
    });
    return (await traced(env.SPACES_WORKER).fetch(await signInternalRequest(request, env.PLATFORM_SECRET))).ok;
  } catch {
    return false;
  }
}

export async function notifyIncidentSubscribers(env: NoticeEnv, update: IncidentUpdate): Promise<void> {
  const log = createLogger("router");
  try {
    const { results } = await env.PLATFORM_DB.prepare(`SELECT n.tenant_id, n.space_id FROM space_incident_subscriptions n
        JOIN spaces s ON s.id = n.space_id AND s.tenant_id = n.tenant_id AND s.status = 'active' ORDER BY n.space_id LIMIT ?`)
      .bind(MAX_SPACES + 1).all<{ tenant_id: string; space_id: string }>();
    if (results.length > MAX_SPACES) log.error("incident notices capped", { limit: MAX_SPACES });
    const spaces = results.slice(0, MAX_SPACES);
    let failed = 0;
    for (let at = 0; at < spaces.length; at += AT_ONCE) {
      await Promise.all(spaces.slice(at, at + AT_ONCE).map(async (space) => {
        if (!await deliver(env, space, update) && !await deliver(env, space, update)) failed++;
      }));
    }
    if (failed) log.error("incident notices not delivered", { failed, update_id: update.id });
  } catch (error) {
    log.error("incident notices failed", { error: error instanceof Error ? error.message : String(error) });
  }
}
