// 11.G2: account deletion with a 30-day grace period. Nothing is erased until `execute_after`; until the cron has
// taken the row the owner can cancel. Then, in order: legacy runtime data, export files, the account itself (the
// existing DELETE /product-users/me, passed in as `eraseAccount`). Every step is safe to repeat.
import { errorLabel } from "@naelao/http";
import { callStore, memberSpaces, sessionMemory, type DataExportDeps, type DataExportEnv, type StoreIndex } from "./data-export-job.js";

export const DELETION_GRACE_MS = 30 * 86_400_000;
const RETRY_MS = 60 * 60_000;
const OWNER_WAIT_MS = 86_400_000;

export interface AccountDeletionDeps<E> extends DataExportDeps<E> {
  /** True once the account is fully erased; false to try again later. */
  eraseAccount: (env: E, who: { tenantId: string; spaceId: string; userId: string }) => Promise<boolean>;
}
interface Row { product_space_id: string; end_user_id: string; tenant_id: string }

/** Spaces that would be left with members but no owner: this person is their only one. */
export async function soleOwnedSpaces(db: D1Database, tenantId: string, userId: string): Promise<string[]> {
  const { results } = await db.prepare(
    `SELECT m.space_id AS id FROM space_members m JOIN spaces s ON s.id = m.space_id AND s.tenant_id = m.tenant_id
     WHERE m.tenant_id = ? AND m.end_user_id = ? AND m.role = 'owner' AND s.status != 'deleted'
       AND NOT EXISTS (SELECT 1 FROM space_members o WHERE o.space_id = m.space_id AND o.tenant_id = m.tenant_id AND o.end_user_id != m.end_user_id AND o.role = 'owner' AND o.suspended_at IS NULL)
       AND EXISTS (SELECT 1 FROM space_members x WHERE x.space_id = m.space_id AND x.tenant_id = m.tenant_id AND x.end_user_id != m.end_user_id)
     ORDER BY m.space_id`,
  ).bind(tenantId, userId).all<{ id: string }>();
  return results.map((row) => row.id);
}

/** True only once the sweep has taken this deletion after its grace period. The immediate erasure route asks
 *  this, so it cannot be used to skip the 30 days. */
export async function deletionIsDue(db: D1Database, who: { tenantId: string; productId: string; userId: string }): Promise<boolean> {
  return Boolean(await db.prepare(
    "SELECT 1 AS due FROM account_deletions WHERE tenant_id = ? AND product_space_id = ? AND end_user_id = ? AND status = 'running'",
  ).bind(who.tenantId, who.productId, who.userId).first());
}

async function deletePrefix(bucket: R2Bucket, prefix: string) {
  for (;;) {
    const list = await bucket.list({ prefix, limit: 1000 });
    if (list.objects.length) await bucket.delete(list.objects.map((object) => object.key));
    if (!list.truncated) return;
  }
}

async function eraseLegacyRuntime<E extends DataExportEnv>(env: E, deps: DataExportDeps<E>, row: Row) {
  for (const spaceId of await memberSpaces(env.PLATFORM_DB, row.tenant_id, row.product_space_id, row.end_user_id)) {
    const who = { tenantId: row.tenant_id, spaceId, userId: row.end_user_id, scope: "user" as const };
    const index = await callStore<E, StoreIndex>(env, deps, who, "index");
    const targets = await callStore<E, { project_ids: string[]; session_ids: string[] }>(env, deps, who, "erase-runtime");
    // Before the chats are erased: they are how the agent sessions are found.
    await sessionMemory(env, who, "erase", index, new Set(targets.project_ids));
    if (env.SCRIPTS_R2) for (const projectId of targets.project_ids) await deletePrefix(env.SCRIPTS_R2, `spaces/${spaceId}/projects/${projectId}/workspace/`);
    const sessions = JSON.stringify(targets.session_ids);
    const { results } = await env.PLATFORM_DB.prepare("SELECT r2_key FROM artifacts WHERE tenant_id = ? AND space_id = ? AND session_id IN (SELECT value FROM json_each(?))")
      .bind(row.tenant_id, spaceId, sessions).all<{ r2_key: string }>();
    // Without the bucket the rows stay, so the objects can still be found.
    if (!results.length || !env.ARTIFACT_R2_BUCKET) continue;
    for (const item of results) await env.ARTIFACT_R2_BUCKET.delete(item.r2_key);
    await env.PLATFORM_DB.prepare("DELETE FROM artifacts WHERE tenant_id = ? AND space_id = ? AND session_id IN (SELECT value FROM json_each(?))").bind(row.tenant_id, spaceId, sessions).run();
  }
}

async function eraseExports(env: DataExportEnv, row: Row) {
  const { results } = await env.PLATFORM_DB.prepare("SELECT r2_key FROM data_export_jobs WHERE tenant_id = ? AND end_user_id = ? AND r2_key IS NOT NULL")
    .bind(row.tenant_id, row.end_user_id).all<{ r2_key: string }>();
  for (const job of results) await env.EXPORTS_BUCKET.delete(job.r2_key);
  await env.PLATFORM_DB.prepare("DELETE FROM data_export_jobs WHERE tenant_id = ? AND end_user_id = ?").bind(row.tenant_id, row.end_user_id).run();
}

export async function sweepAccountDeletions<E extends DataExportEnv>(env: E, deps: AccountDeletionDeps<E>, now = Date.now()): Promise<void> {
  const at = new Date(now).toISOString(), next = new Date(now + RETRY_MS).toISOString();
  const { results } = await env.PLATFORM_DB.prepare(
    `SELECT product_space_id, end_user_id, tenant_id FROM account_deletions
     WHERE (status = 'scheduled' AND execute_after <= ?) OR (status = 'running' AND next_attempt_at <= ?) ORDER BY execute_after LIMIT 5`,
  ).bind(at, at).all<Row>();
  for (const row of results) {
    // Became the only owner during the grace period: wait, so a Space is not orphaned. The person can still cancel.
    if ((await soleOwnedSpaces(env.PLATFORM_DB, row.tenant_id, row.end_user_id)).length) {
      await env.PLATFORM_DB.prepare("UPDATE account_deletions SET execute_after = ? WHERE product_space_id = ? AND end_user_id = ? AND tenant_id = ? AND status = 'scheduled'")
        .bind(new Date(now + OWNER_WAIT_MS).toISOString(), row.product_space_id, row.end_user_id, row.tenant_id).run();
      continue;
    }
    // The claim also loses against a cancel that arrived after the SELECT.
    const claim = await env.PLATFORM_DB.prepare(
      `UPDATE account_deletions SET status = 'running', attempts = attempts + 1, next_attempt_at = ?
       WHERE product_space_id = ? AND end_user_id = ? AND tenant_id = ? AND ((status = 'scheduled' AND execute_after <= ?) OR (status = 'running' AND next_attempt_at <= ?))`,
    ).bind(next, row.product_space_id, row.end_user_id, row.tenant_id, at, at).run();
    if (!claim.meta.changes) continue;
    try {
      await eraseLegacyRuntime(env, deps, row);
      await eraseExports(env, row);
      if (!await deps.eraseAccount(env, { tenantId: row.tenant_id, spaceId: row.product_space_id, userId: row.end_user_id })) continue;
      await env.PLATFORM_DB.prepare("UPDATE account_deletions SET status = 'completed', completed_at = ?, next_attempt_at = NULL WHERE product_space_id = ? AND end_user_id = ? AND tenant_id = ?")
        .bind(at, row.product_space_id, row.end_user_id, row.tenant_id).run();
    } catch (error) {
      console.error("account_deletion_failed", errorLabel(error));
    }
  }
}
