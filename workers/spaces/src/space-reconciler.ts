import type { ProvisionMessage } from "./create-space.js";
import { deliverProvisioningOutboxEntry } from "./provisioning-outbox.js";

type Db = Pick<D1Database, "prepare" | "batch">;
type QueueSender = Pick<Queue<ProvisionMessage>, "send">;

/** Parse and validate the saved original provisioning intent; null when it cannot be replayed. */
export async function readProvisioningIntent(
  db: Pick<D1Database, "prepare">,
  tenantId: string,
  spaceId: string,
): Promise<{ message: ProvisionMessage; outboxStatus: string } | { error: "missing" | "invalid" }> {
  const saved = await db.prepare(
    "SELECT tenant_id,payload_json,status FROM space_provisioning_outbox WHERE space_id=?",
  ).bind(spaceId).first<{ tenant_id: string; payload_json: string; status: string }>();
  if (!saved || saved.tenant_id !== tenantId || !["sent", "pending"].includes(saved.status)) return { error: "missing" };
  let message: ProvisionMessage;
  try { message = JSON.parse(saved.payload_json) as ProvisionMessage; } catch { return { error: "invalid" }; }
  if (message.type !== "space_provision" || message.spaceId !== spaceId || message.tenantId !== tenantId ||
    typeof message.spaceTypeId !== "string" || typeof message.spaceName !== "string") return { error: "invalid" };
  return { message, outboxStatus: saved.status };
}

/**
 * Reset the outbox row to `pending` and (for an `error` Space) move it back to `provisioning` in one
 * batch, then deliver the original intent. Shared by the owner retry route and the reconciler.
 * Returns false when the Space is no longer in a retryable state (concurrent change).
 */
export async function requeueSpaceProvisioning(
  db: Db,
  queue: QueueSender,
  tenantId: string,
  spaceId: string,
): Promise<boolean> {
  const results = await db.batch([
    db.prepare(
      `UPDATE space_provisioning_outbox SET status='pending', next_attempt_at=datetime('now'),
       sent_at=NULL,last_error=NULL,updated_at=datetime('now')
       WHERE space_id=? AND tenant_id=? AND status IN ('sent','pending')
         AND EXISTS (SELECT 1 FROM spaces WHERE id=? AND tenant_id=? AND status IN ('error','provisioning'))`,
    ).bind(spaceId, tenantId, spaceId, tenantId),
    db.prepare(
      `UPDATE spaces SET status='provisioning',updated_at=datetime('now')
       WHERE id=? AND tenant_id=? AND status IN ('error','provisioning')
         AND EXISTS (SELECT 1 FROM space_provisioning_outbox WHERE space_id=? AND tenant_id=? AND status='pending')`,
    ).bind(spaceId, tenantId, spaceId, tenantId),
  ]);
  if (!results[1]?.meta.changes) return false;
  await deliverProvisioningOutboxEntry(db, queue, spaceId);
  return true;
}

export interface StuckSpaceOptions {
  /** Default true. Apply requires an explicit false. */
  dryRun?: boolean | undefined;
  /** Spaces whose last update is older than this are considered stuck. Default 30. */
  olderThanMinutes?: number | undefined;
  limit?: number | undefined;
  /** Restrict to one tenant; null/undefined scans all tenants (operator-only). */
  tenantId?: string | null | undefined;
}

export interface StuckSpaceReport {
  dry_run: boolean;
  older_than_minutes: number;
  scanned: number;
  by_status: { error: number; provisioning: number };
  /** Space ids that were (apply) or would be (dry run) re-queued. */
  retry: string[];
  /** Left alone: id plus reason (`dispatcher_owned`, `no_saved_intent`, `invalid_saved_intent`, `concurrent_change`). */
  skipped: Array<{ space_id: string; reason: string }>;
}

/**
 * Find Spaces stuck in `error` or `provisioning` past the threshold and re-queue the original
 * provisioning intent (same path as the owner retry route). Product ids are excluded exactly as
 * the provisioner does. Dry-run performs reads only.
 */
export async function reconcileStuckSpaces(
  db: Db,
  queue: QueueSender | undefined,
  options: StuckSpaceOptions = {},
): Promise<StuckSpaceReport> {
  const dryRun = options.dryRun !== false;
  const olderThan = Math.max(1, Math.min(10_080, Math.trunc(options.olderThanMinutes ?? 30)));
  const limit = Math.max(1, Math.min(500, Math.trunc(options.limit ?? 100)));
  if (!dryRun && !queue) throw new Error("provisioning_unavailable");
  const tenantFilter = options.tenantId ? "AND s.tenant_id = ?" : "";
  const binds: unknown[] = [`-${olderThan} minutes`];
  if (options.tenantId) binds.push(options.tenantId);
  binds.push(limit);
  const rows = await db.prepare(
    `SELECT s.id, s.tenant_id, s.status, o.status AS outbox_status
       FROM spaces s LEFT JOIN space_provisioning_outbox o ON o.space_id = s.id
      WHERE s.status IN ('error','provisioning')
        AND julianday(COALESCE(s.updated_at, s.created_at)) < julianday('now', ?)
        AND NOT EXISTS (SELECT 1 FROM products p WHERE p.id = s.id)
        ${tenantFilter}
      ORDER BY COALESCE(s.updated_at, s.created_at), s.id LIMIT ?`,
  ).bind(...binds).all<{ id: string; tenant_id: string; status: "error" | "provisioning"; outbox_status: string | null }>();

  const report: StuckSpaceReport = {
    dry_run: dryRun, older_than_minutes: olderThan, scanned: 0,
    by_status: { error: 0, provisioning: 0 }, retry: [], skipped: [],
  };
  for (const row of rows.results ?? []) {
    report.scanned++;
    report.by_status[row.status]++;
    // A pending provisioning row is owned by the 5-minute outbox dispatcher; leave it alone.
    if (row.status === "provisioning" && row.outbox_status === "pending") {
      report.skipped.push({ space_id: row.id, reason: "dispatcher_owned" });
      continue;
    }
    const intent = await readProvisioningIntent(db, row.tenant_id, row.id);
    if ("error" in intent) {
      report.skipped.push({ space_id: row.id, reason: intent.error === "missing" ? "no_saved_intent" : "invalid_saved_intent" });
      continue;
    }
    if (dryRun) { report.retry.push(row.id); continue; }
    if (await requeueSpaceProvisioning(db, queue!, row.tenant_id, row.id)) {
      report.retry.push(row.id);
      console.warn(JSON.stringify({ event: "space_reconciled", space_id: row.id, tenant_id: row.tenant_id, from_status: row.status }));
    } else {
      report.skipped.push({ space_id: row.id, reason: "concurrent_change" });
    }
  }
  return report;
}
