/**
 * Rollback cleanup steps and their durable retry outbox (spec D21.M2.2).
 * Every step is safe to repeat. A response that is not ok is a failure.
 */
import { errorLabel } from "@naelao/http";
import { mintInternalToken, readBoundedResponseJson, signInternalRequest } from "@naelao/http";
import { checkSsrf } from "@naelao/security";
// A relative path: this worker has no @naelao/tracing link in its node_modules.
import { traced } from "../../../packages/tracing/src/index.js";
import type { Env } from "./index.js";
import { claimProvisionLease, releaseProvisionLease } from "./provisioning-lease.js";

export type CleanupStep =
  | "r2_prefixes" | "portal" | "scheduled_jobs" | "agent_definitions" | "agent_definition"
  | "owner_member" | "space_bot" | "install_record" | "custom_provisioner" | "status" | "space_cache";

export interface CleanupTask {
  tenantId: string;
  spaceId: string;
  step: CleanupStep;
  /** Agent definition id, member user id, SpaceType id or custom provisioner URL; empty for the other steps. */
  target: string;
}

/** The optional third-party lifecycle hook is the only manifest-supplied outbound URL. */
export async function callCustomProvisioner(
  url: string,
  payload: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
  beforeSend?: () => void,
): Promise<Response> {
  const destination = await checkSsrf(url, { fetchImpl });
  if (destination.blocked) throw new Error(`Custom provisioner URL blocked: ${destination.reason ?? "SSRF validation failed"}`);
  beforeSend?.();
  return fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
}

const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 60 * 60_000;
const BATCH_SIZE = 25;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 500);

async function spacesRequest(env: Env, tenantId: string, method: string, path: string): Promise<Response> {
  return traced(env.SPACES_WORKER).fetch(
    await signInternalRequest(new Request(`http://spaces-worker${path}`, {
      method,
      headers: {
        "x-naelao-tenant-id": tenantId,
        "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, tenantId),
      },
    }), env.PLATFORM_SECRET)
  );
}

function ensureOk(response: Response, what: string): void {
  if (!response.ok) throw new Error(`${what} returned ${response.status}`);
}

/** Removes the Space's portal route. The slug key is deleted only while it still points at this Space. */
export async function deletePortalRoute(env: Env, spaceId: string): Promise<void> {
  if (!env.PORTAL_KV) return;
  const meta = await env.PORTAL_KV.get(`portal-space:${spaceId}`, "json") as { slug?: string } | null;
  if (meta?.slug && await env.PORTAL_KV.get(`portal-slug:${meta.slug}`) === spaceId) {
    await env.PORTAL_KV.delete(`portal-slug:${meta.slug}`);
  }
  // Last, so a retry after a failed slug delete can still find the slug.
  await env.PORTAL_KV.delete(`portal-space:${spaceId}`);
}

export async function runCleanupTask(env: Env, task: CleanupTask): Promise<void> {
  const { tenantId, spaceId, step, target } = task;
  switch (step) {
    case "r2_prefixes": {
      let cursor: string | undefined;
      const prefix = `spaces/${spaceId}/`;
      do {
        const list = await env.SCRIPTS_R2.list(cursor ? { prefix, cursor } : { prefix });
        if (list.objects.length > 0) await env.SCRIPTS_R2.delete(list.objects.map((o) => o.key));
        cursor = list.truncated ? list.cursor : undefined;
      } while (cursor);
      return;
    }
    case "portal":
      await deletePortalRoute(env, spaceId);
      return;
    case "scheduled_jobs":
      await env.PLATFORM_DB.prepare("DELETE FROM scheduled_jobs WHERE space_id = ? AND tenant_id = ?").bind(spaceId, tenantId).run();
      return;
    case "agent_definitions": {
      const failures = await deleteAgentDefinitions(env, tenantId, spaceId);
      if (failures.length > 0) throw new Error(failures[0]!.error);
      return;
    }
    case "agent_definition":
      ensureOk(await spacesRequest(env, tenantId, "DELETE",
        `/spaces/${spaceId}/agent-definitions/${encodeURIComponent(target)}`), "agent definition delete");
      return;
    case "owner_member":
      ensureOk(await spacesRequest(env, tenantId, "DELETE",
        `/spaces/${spaceId}/members/${encodeURIComponent(target)}?space_id=${encodeURIComponent(spaceId)}`), "owner member delete");
      return;
    case "space_bot":
      ensureOk(await spacesRequest(env, tenantId, "DELETE", `/spaces/${spaceId}/space-bot`), "space bot delete");
      return;
    case "install_record":
      ensureOk(await spacesRequest(env, tenantId, "DELETE",
        `/internal/space-types-record-install/${encodeURIComponent(target)}?space_id=${encodeURIComponent(spaceId)}`), "install record delete");
      return;
    case "custom_provisioner":
      ensureOk(await callCustomProvisioner(target, { action: "deprovision", spaceId, tenantId }), "custom provisioner deprovision");
      return;
    case "status":
      await env.PLATFORM_DB.prepare(
        "UPDATE spaces SET status = 'error', updated_at = ? WHERE id = ? AND tenant_id = ? AND status IN ('provisioning', 'error')"
      ).bind(new Date().toISOString(), spaceId, tenantId).run();
      return;
    case "space_cache":
      await env.SPACES_KV.delete(`space:${tenantId}:${spaceId}`);
      return;
    default:
      throw new Error(`unknown cleanup step: ${String(step)}`);
  }
}

/** Deletes every agent definition of the space. One failed delete does not stop the others. */
export async function deleteAgentDefinitions(
  env: Env,
  tenantId: string,
  spaceId: string,
): Promise<Array<{ id: string; error: string }>> {
  const listResponse = await spacesRequest(env, tenantId, "GET", `/spaces/${spaceId}/agent-definitions`);
  ensureOk(listResponse, "agent definition list");
  const { data } = await readBoundedResponseJson<{ data?: Array<{ id?: string }> }>(listResponse, 1024 * 1024);
  const failures: Array<{ id: string; error: string }> = [];
  for (const row of data ?? []) {
    if (!row.id || row.id.length > 256) continue;
    try {
      await runCleanupTask(env, { tenantId, spaceId, step: "agent_definition", target: row.id });
    } catch (error) {
      failures.push({ id: row.id, error: errorText(error) });
    }
  }
  return failures;
}

/** Never throws: when the outbox itself cannot be written, the loss is logged. */
export async function recordCleanupFailure(env: Env, task: CleanupTask, error: unknown): Promise<void> {
  const { tenantId, spaceId, step, target } = task;
  console.error(`[provisioner] Rollback ${step} failed for ${spaceId}:`, errorLabel(error));
  const now = Date.now();
  try {
    await env.PLATFORM_DB.prepare(
      `INSERT INTO provisioner_cleanup_outbox (tenant_id, space_id, step, target, next_attempt_at, last_error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(tenant_id, space_id, step, target) DO UPDATE SET last_error = excluded.last_error`
    ).bind(tenantId, spaceId, step, target, now, errorText(error), now).run();
  } catch (outboxError) {
    console.error(`[provisioner] Could not record ${step} cleanup for ${spaceId}:`, errorLabel(outboxError));
  }
}

interface OutboxRow {
  tenant_id: string;
  space_id: string;
  step: CleanupStep;
  target: string;
  attempts: number;
}

/**
 * Redelivers due rows. It holds the space's provisioning lease while it works, so it cannot delete what a
 * running attempt is creating. Rows of a space that a later attempt made active are dropped unexecuted.
 */
export async function retryCleanupOutbox(env: Env, nowMs = Date.now()): Promise<void> {
  const { results } = await env.PLATFORM_DB.prepare(
    `SELECT tenant_id, space_id, step, target, attempts FROM provisioner_cleanup_outbox
     WHERE next_attempt_at <= ? ORDER BY next_attempt_at LIMIT ?`
  ).bind(nowMs, BATCH_SIZE).all<OutboxRow>();

  for (const row of results) {
    const { tenant_id: tenantId, space_id: spaceId, step, target } = row;
    const key = [tenantId, spaceId, step, target] as const;
    try {
      const leaseToken = crypto.randomUUID();
      if (!(await claimProvisionLease(env.PLATFORM_DB, spaceId, tenantId, leaseToken, nowMs))) continue;
      try {
        const space = await env.PLATFORM_DB.prepare("SELECT status FROM spaces WHERE id = ? AND tenant_id = ?")
          .bind(spaceId, tenantId).first<{ status: string }>();
        try {
          if (space?.status !== "active") await runCleanupTask(env, { tenantId, spaceId, step, target });
          await env.PLATFORM_DB.prepare(
            "DELETE FROM provisioner_cleanup_outbox WHERE tenant_id = ? AND space_id = ? AND step = ? AND target = ?"
          ).bind(...key).run();
        } catch (error) {
          const delay = Math.min(RETRY_BASE_MS * 2 ** Math.min(row.attempts, 16), RETRY_MAX_MS);
          console.warn(`[provisioner] Cleanup retry ${row.attempts + 1} of ${step} failed for ${spaceId}: ${errorLabel(error)}`);
          await env.PLATFORM_DB.prepare(
            `UPDATE provisioner_cleanup_outbox SET attempts = attempts + 1, next_attempt_at = ?, last_error = ?
             WHERE tenant_id = ? AND space_id = ? AND step = ? AND target = ?`
          ).bind(nowMs + delay, errorText(error), ...key).run();
        }
      } finally {
        await releaseProvisionLease(env.PLATFORM_DB, spaceId, tenantId, leaseToken);
      }
    } catch (error) {
      console.error(`[provisioner] Cleanup retry could not run for ${spaceId}:`, errorLabel(error));
    }
  }
}
