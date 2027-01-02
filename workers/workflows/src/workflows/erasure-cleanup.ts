import type { WorkflowStep } from "cloudflare:workers";
import { mintInternalToken, readBoundedResponseJson, signInternalRequest, upgradeInternalRequest } from "@naelao/http";
import { TENANT_ERASURE_TABLES } from "./erasure-table-policy.js";
import { traced } from "../../../../packages/tracing/src/index.js";

const MAX_DOCUMENT_CHUNKS = 12_000;
const R2_DELETE_BATCH_SIZE = 100;
const KV_DELETE_BATCH_SIZE = 100;
export const SPACE_ERASURE_TABLES = [
  "bot_models",
  "night_learning_cases",
  "night_learning_settings",
  "night_learning_tips",
  "space_credit_alerts",
  "space_default_languages",
  "space_incident_subscriptions",
  "public_api_chats",
  "public_api_keys",
  "active_sessions", "run_timeline_steps", "space_ownership_transfers", "thread_sessions", "threads", "kb_document_mutation_leases",
  // Knowledge operational state; refresh schedules reference documents and are removed first.
  "kb_source_refresh_schedules", "kb_source_refresh_operations", "kb_document_idempotency_requests",
  "kb_search_cache_freshness", "kb_website_crawl_pages", "kb_website_crawl_operations",
  "kb_chunks", "kb_documents",
  "agent_email_addresses", "agi_runs", "artifacts", "attachment_copy_claims", "blueprint_export_jobs",
  "space_domains", "capability_nonces", "channel_attachments", "channel_links", "channel_pairings", "website_widgets", "website_widget_usage", "environment_jobs", "whatsapp_last_inbound", "bot_telegram_connections",
  "product_link_migration_issues",
  "bot_app_grant_audit", "bot_app_grants",
  "connector_alias_audit", "connector_aliases", "customer_voice_call_admissions",
  "customer_voice_purchase_quotes", "customer_voice_number_bindings", "customer_voice_space_policies",
  "desk_drop_tickets", "email_attachment_ocr_usage", "email_inbound_attachments", "email_reply_routes",
  "eval_runs", "eval_suites", "extension_provider_routes", "extension_provider_connections",
  "extension_app_allowances", "extension_app_changes", "extension_publisher_keys", "installed_extensions", "kb_external_publication_documents",
  "kb_external_publications", "fde_graduations", "llm_token_reservations",
  "mcp_servers", "oauth_sessions", "oauth_providers",
  "project_access", "project_agent_email_addresses", "project_steward_decisions", "project_steward_runs",
  "recipe_installations", "scheduled_job_notes", "scheduled_job_outbound_counts", "scheduled_job_runs", "scheduled_jobs", "space_compliance_policy",
  "space_credential_keys", "space_credentials", "space_members", "triggers", "virtual_cli_commands",
  "webhook_subscriptions", "workflow_budget_reservations", "workflow_executions_v2",
  // Assistant communication and provisioning D1 rows contain identity and message metadata.
  // Their external profiles/callbacks are purged before this final scoped database cleanup.
  "assistant_active_voice_endpoints", "assistant_approval_decisions", "assistant_live_calls",
  "assistant_mail_ingress_usage", "assistant_verification_waits", "space_provisioning_outbox",
  "assistant_agentport_event_routes", "assistant_agentport_thread_event_routes",
  "assistant_agentmail_accounts", "assistant_agentport_event_runs",
  // Member channel contacts and routing state hold personal contact details; their audit rows
  // are retained (erasure-table-policy.ts).
  "assistant_channel_member_access", "assistant_channel_member_contact_challenges",
  "assistant_channel_member_contacts", "assistant_channel_member_customer_test_challenges",
  "assistant_channel_member_customer_test_sessions", "assistant_channel_member_route_selections",
  "assistant_telnyx_extension_stream_sessions", "extension_resource_jobs",
  "managed_service_model_results", "managed_service_cost_budget_alert_deliveries",
  "managed_service_cost_budget_email_deliveries", "notification_preferences", "approval_email_queue",
  "project_main_private_state_manifests", "project_main_restart_recipe_sets", "project_main_runtime_profiles",
  "sidecar_runtime_execution_profiles", "space_chat_retention", "space_department_leads",
  "space_member_invitation_email_outbox", "space_member_invitations",
  "space_action_limits", "space_action_limit_revisions", "space_message_counts",
  // Blackboard content and delivery state is Space-owned operational data, not retained audit
  // history. Remove dependent rows before events so deletion also works where FK cascades are off.
  "space_blackboard_event_receipts", "space_blackboard_delivery", "space_blackboard_wakes",
  "space_blackboard_policy_uses", "space_blackboard_requests", "space_blackboard_cards",
  "space_blackboard_policies", "space_blackboard_sharing_policies", "space_blackboard_events",
] as const;

/** Stable audit keys make D1 writes idempotent when a Workflow step retries after a lost response. */
export function erasureAuditId(kind: "requested" | "completed", requestId: string): string {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(requestId)) throw new Error("Invalid erasure request identifier");
  return `erasure-${kind}-${requestId}`;
}

/** Erase every project coordinator before the broad R2 space-prefix sweep. Project IDs are
 * enumerated by the owning SpaceDO through an internal HMAC route; caller input cannot select a
 * different tenant or omit archived projects. */
export async function eraseWorkspaceCoordinatorsForSpace(input: {
  tenantId: string;
  spaceId: string;
  jurisdiction: "global" | "eu";
  platformSecret: string;
  spacesWorker: Fetcher;
  agentsWorker: Fetcher;
  after?: string;
}): Promise<{ erasedCount: number; nextCursor: string | null; hasMore: boolean }> {
  const token = await mintInternalToken(input.platformSecret, input.tenantId);
  const headers = { "x-naelao-tenant-id": input.tenantId, "x-naelao-internal-token": token };
  const query = new URLSearchParams({ limit: "100" });
  if (input.after) query.set("after", input.after);
  const listed = await traced(input.spacesWorker).fetch(await upgradeInternalRequest(new Request(`http://spaces/internal/spaces/${encodeURIComponent(input.spaceId)}/workspace-projects?${query}`, { headers }), input.platformSecret));
  if (!listed.ok) throw new Error(`Workspace project enumeration failed (${listed.status})`);
  const listBody = await listed.json<{ projectIds?: unknown; nextCursor?: unknown; hasMore?: unknown }>().catch(() => ({} as { projectIds?: unknown; nextCursor?: unknown; hasMore?: unknown }));
  if (!Array.isArray(listBody.projectIds) || listBody.projectIds.length > 100 || typeof listBody.hasMore !== "boolean" ||
      (listBody.nextCursor !== null && typeof listBody.nextCursor !== "string")) throw new Error("Invalid workspace project enumeration response");
  let nextCursor: string | null = listBody.nextCursor as string | null;
  if (listBody.hasMore && (!nextCursor || nextCursor === input.after)) throw new Error("Invalid workspace project enumeration cursor");
  const projectIds = new Set(listBody.projectIds);
  for (const projectId of projectIds) {
    if (typeof projectId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(projectId)) throw new Error("Invalid project identifier during workspace erasure");
    const scope = { tenantId: input.tenantId, spaceId: input.spaceId, projectId, jurisdiction: input.jurisdiction };
    let cursor: string | undefined;
    let cleanupPage = 0;
    do {
      const erased = await traced(input.agentsWorker).fetch(await upgradeInternalRequest(new Request("http://agents/internal/workspaces/delete-project", {
        method: "POST", headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ scope, confirm: true, ...(cursor ? { cursor } : {}) }),
      }), input.platformSecret));
      if (!erased.ok) throw new Error(`Workspace project cleanup failed for ${projectId} (${erased.status})`);
      const cleanup = await erased.json<{ hasMore?: unknown; nextCursor?: unknown }>().catch(() => ({} as { hasMore?: unknown; nextCursor?: unknown }));
      if (typeof cleanup.hasMore !== "boolean" || (cleanup.hasMore && (typeof cleanup.nextCursor !== "string" || cleanup.nextCursor === cursor))) {
        throw new Error(`Invalid workspace project cleanup cursor for ${projectId}`);
      }
      cursor = cleanup.hasMore ? cleanup.nextCursor as string : undefined;
      cleanupPage++;
      if (cleanupPage > 10_000) throw new Error(`Workspace project cleanup page limit exceeded for ${projectId}`);
    } while (cursor);
  }
  return { erasedCount: projectIds.size, nextCursor, hasMore: listBody.hasMore };
}

/** Checkpoint tenant erasure after each space so large tenants do not occupy one workflow step. */
export async function eraseSpacesInSteps(
  db: Pick<D1Database, "prepare">,
  tenantId: string,
  step: WorkflowStep,
  eraseSpace: (spaceId: string) => Promise<void>,
): Promise<number> {
  let afterSpaceId = "";
  let pageIndex = 0;
  let spacesProcessed = 0;
  for (;;) {
    const spaces = await step.do(`list-space-page-${pageIndex}`, async () => {
      const { results } = await db.prepare(
        "SELECT id FROM spaces WHERE tenant_id = ? AND id > ? ORDER BY id LIMIT 100",
      ).bind(tenantId, afterSpaceId).all<{ id: string }>();
      return results;
    });
    if (spaces.length === 0) return spacesProcessed;
    const nextSpaceId = spaces[spaces.length - 1]?.id;
    if (!nextSpaceId || nextSpaceId <= afterSpaceId) throw new Error("Invalid space erasure pagination cursor");
    for (const { id } of spaces) {
      if (!id || id <= afterSpaceId) throw new Error("Invalid space erasure pagination cursor");
      await step.do(`erase-space-${spacesProcessed}`, () => eraseSpace(id));
      spacesProcessed++;
      afterSpaceId = id;
    }
    if (afterSpaceId !== nextSpaceId) throw new Error("Invalid space erasure pagination cursor");
    pageIndex++;
  }
}

export async function deleteKvPrefix(
  kv: Pick<KVNamespace, "list" | "delete">,
  prefix: string
): Promise<number> {
  let cursor: string | undefined;
  const seenCursors = new Set<string>();
  let deleted = 0;
  do {
    const listed = await kv.list(cursor === undefined ? { prefix } : { prefix, cursor });
    for (let start = 0; start < listed.keys.length; start += KV_DELETE_BATCH_SIZE) {
      const batch = listed.keys.slice(start, start + KV_DELETE_BATCH_SIZE);
      await Promise.all(batch.map(({ name }) => kv.delete(name)));
      deleted += batch.length;
    }
    if (listed.list_complete) return deleted;
    const nextCursor = listed.cursor;
    if (!nextCursor || seenCursors.has(nextCursor)) {
      throw new Error("KV erasure returned a missing or repeated cursor");
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  } while (cursor !== undefined);
  return deleted;
}

export interface ErasureDocument {
  id: string;
  project_id: string | null;
  chunk_count: number | null;
}

/** Queue provider deletion before erasure removes local allocation records. Uncertain provider
 * results stay in the outbox for read-only inspection; they never replay create, execution or
 * deletion side effects. */
export async function queueSandboxProviderDeletions(
  db: D1Database,
  scope: { tenantId?: string; spaceId?: string },
  now = new Date().toISOString(),
): Promise<{ queued: number; unresolved: number }> {
  if (!scope.tenantId && !scope.spaceId) throw new Error("sandbox_deletion_scope_required");
  const query = scope.spaceId && scope.tenantId
    ? db.prepare(`SELECT a.id AS allocation_id,a.connection_id,a.provider,a.external_id,a.generation,
                         c.id AS computer_id,c.tenant_id,c.space_id,c.project_id
                    FROM sandbox_allocations a JOIN sandbox_computers c ON c.id=a.computer_id
                   WHERE c.tenant_id=? AND c.space_id=? AND a.status!='destroyed' ORDER BY c.id,a.generation`).bind(scope.tenantId, scope.spaceId)
    : scope.spaceId
    ? db.prepare(`SELECT a.id AS allocation_id,a.connection_id,a.provider,a.external_id,a.generation,
                         c.id AS computer_id,c.tenant_id,c.space_id,c.project_id
                    FROM sandbox_allocations a JOIN sandbox_computers c ON c.id=a.computer_id
                   WHERE c.space_id=? AND a.status!='destroyed' ORDER BY c.id,a.generation`).bind(scope.spaceId)
    : db.prepare(`SELECT a.id AS allocation_id,a.connection_id,a.provider,a.external_id,a.generation,
                         c.id AS computer_id,c.tenant_id,c.space_id,c.project_id
                    FROM sandbox_allocations a JOIN sandbox_computers c ON c.id=a.computer_id
                   WHERE c.tenant_id=? AND a.status!='destroyed' ORDER BY c.id,a.generation`).bind(scope.tenantId);
  const { results } = await query.all<{
    allocation_id: string; connection_id: string; provider: string; external_id: string | null;
    generation: number; computer_id: string; tenant_id: string; space_id: string | null; project_id: string | null;
  }>();
  let queued = 0;
  let unresolved = 0;
  for (const allocation of results ?? []) {
    const operationKey = `delete:${await sha256Text(`${allocation.tenant_id}\0${allocation.allocation_id}\0${allocation.generation}`)}`;
    const id = `spdel_${operationKey.slice("delete:".length)}`;
    const missingIdentity = !allocation.external_id;
    const result = await db.prepare(
      `INSERT OR IGNORE INTO sandbox_provider_deletion_operations
        (id,tenant_id,space_id,project_id,computer_id,allocation_id,connection_id,provider,external_id,generation,
         operation_key,status,reason_code,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).bind(id, allocation.tenant_id, allocation.space_id, allocation.project_id, allocation.computer_id,
      allocation.allocation_id, allocation.connection_id, allocation.provider, allocation.external_id,
      allocation.generation, operationKey, missingIdentity ? "retained" : "pending",
      missingIdentity ? "allocation_identity_unknown" : null, now, now).run();
    queued += result.meta.changes;
    if (missingIdentity) unresolved++;
  }

  if (scope.spaceId && scope.tenantId) {
    await db.prepare(`UPDATE sandbox_grants SET revoked_at=COALESCE(revoked_at,?) WHERE tenant_id=? AND computer_id IN
      (SELECT id FROM sandbox_computers WHERE tenant_id=? AND space_id=?)`).bind(now, scope.tenantId, scope.tenantId, scope.spaceId).run();
    await db.prepare(`UPDATE sandbox_computers SET state=CASE
        WHEN EXISTS (SELECT 1 FROM sandbox_allocations a WHERE a.computer_id=sandbox_computers.id AND a.status!='destroyed' AND a.external_id IS NULL) THEN 'recovery_required'
        WHEN EXISTS (SELECT 1 FROM sandbox_allocations a WHERE a.computer_id=sandbox_computers.id AND a.status!='destroyed') THEN 'deleting'
        ELSE 'deleted' END,
        deleted_at=CASE WHEN NOT EXISTS (SELECT 1 FROM sandbox_allocations a WHERE a.computer_id=sandbox_computers.id AND a.status!='destroyed') THEN COALESCE(deleted_at,?) ELSE deleted_at END,
        updated_at=? WHERE tenant_id=? AND space_id=? AND deleted_at IS NULL`).bind(now, now, scope.tenantId, scope.spaceId).run();
  } else if (scope.spaceId) {
    await db.prepare(`UPDATE sandbox_grants SET revoked_at=COALESCE(revoked_at,?) WHERE tenant_id IN
      (SELECT tenant_id FROM sandbox_computers WHERE space_id=?) AND computer_id IN
      (SELECT id FROM sandbox_computers WHERE space_id=?)`).bind(now, scope.spaceId, scope.spaceId).run();
    await db.prepare(`UPDATE sandbox_computers SET state=CASE
        WHEN EXISTS (SELECT 1 FROM sandbox_allocations a WHERE a.computer_id=sandbox_computers.id AND a.status!='destroyed' AND a.external_id IS NULL) THEN 'recovery_required'
        WHEN EXISTS (SELECT 1 FROM sandbox_allocations a WHERE a.computer_id=sandbox_computers.id AND a.status!='destroyed') THEN 'deleting'
        ELSE 'deleted' END,
        deleted_at=CASE WHEN NOT EXISTS (SELECT 1 FROM sandbox_allocations a WHERE a.computer_id=sandbox_computers.id AND a.status!='destroyed') THEN COALESCE(deleted_at,?) ELSE deleted_at END,
        updated_at=? WHERE space_id=? AND deleted_at IS NULL`).bind(now, now, scope.spaceId).run();
  } else {
    await db.prepare("UPDATE sandbox_grants SET revoked_at=COALESCE(revoked_at,?) WHERE tenant_id=?").bind(now, scope.tenantId).run();
    await db.prepare(`UPDATE sandbox_computers SET state=CASE
        WHEN EXISTS (SELECT 1 FROM sandbox_allocations a WHERE a.computer_id=sandbox_computers.id AND a.status!='destroyed' AND a.external_id IS NULL) THEN 'recovery_required'
        WHEN EXISTS (SELECT 1 FROM sandbox_allocations a WHERE a.computer_id=sandbox_computers.id AND a.status!='destroyed') THEN 'deleting'
        ELSE 'deleted' END,
        deleted_at=CASE WHEN NOT EXISTS (SELECT 1 FROM sandbox_allocations a WHERE a.computer_id=sandbox_computers.id AND a.status!='destroyed') THEN COALESCE(deleted_at,?) ELSE deleted_at END,
        updated_at=? WHERE tenant_id=? AND deleted_at IS NULL`).bind(now, now, scope.tenantId).run();
    await db.prepare("UPDATE sandbox_connections SET status='revoked',updated_at=? WHERE tenant_id=?").bind(now, scope.tenantId).run();
  }
  await db.prepare(scope.spaceId && scope.tenantId
    ? "UPDATE sandbox_filesystems SET status='retired',updated_at=? WHERE tenant_id=? AND space_id=?"
    : scope.spaceId ? "UPDATE sandbox_filesystems SET status='retired',updated_at=? WHERE space_id=?"
    : "UPDATE sandbox_filesystems SET status='retired',updated_at=? WHERE tenant_id=?")
    .bind(...(scope.spaceId && scope.tenantId ? [now, scope.tenantId, scope.spaceId] : [now, scope.spaceId ?? scope.tenantId])).run();
  return { queued, unresolved };
}

async function sha256Text(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function eraseSandboxWorkspaceBlobs(db: D1Database, bucket: R2Bucket | undefined, scope: { spaceId?: string; tenantId?: string }): Promise<void> {
  if (!bucket) return;
  let afterKey = "";
  for (;;) {
    const query = scope.spaceId && scope.tenantId
      ? db.prepare("SELECT b.object_key FROM sandbox_workspace_blobs b JOIN sandbox_filesystems f ON f.id=b.filesystem_id WHERE f.tenant_id=? AND f.space_id=? AND b.object_key>? ORDER BY b.object_key LIMIT 1000").bind(scope.tenantId, scope.spaceId, afterKey)
      : scope.spaceId
      ? db.prepare("SELECT b.object_key FROM sandbox_workspace_blobs b JOIN sandbox_filesystems f ON f.id=b.filesystem_id WHERE f.space_id=? AND b.object_key>? ORDER BY b.object_key LIMIT 1000").bind(scope.spaceId, afterKey)
      : db.prepare("SELECT object_key FROM sandbox_workspace_blobs WHERE tenant_id=? AND object_key>? ORDER BY object_key LIMIT 1000").bind(scope.tenantId, afterKey);
    const { results } = await query.all<{ object_key: string }>();
    if (!results.length) return;
    await bucket.delete(results.map((row) => row.object_key));
    const next = results[results.length - 1]?.object_key;
    if (!next || next <= afterKey) throw new Error("Invalid sandbox blob erasure cursor");
    afterKey = next;
  }
}

/** Part 33: a partner's offered releases are their code, so deleting the Space or organisation removes the copies and
 * rows. Copies already installed in other customers' Spaces are theirs to keep. */
async function erasePartnerReleases(db: D1Database, bucket: R2Bucket | undefined, column: "publisher_space_id" | "publisher_tenant_id", id: string): Promise<void> {
  if (bucket) {
    const { results } = await db.prepare(`SELECT id, artifact_paths_json FROM partner_releases WHERE ${column} = ?`).bind(id)
      .all<{ id: string; artifact_paths_json: string }>();
    const keys = (results ?? []).flatMap(row => (JSON.parse(row.artifact_paths_json) as string[]).map(path => `partner-releases/${row.id}/${path.slice(2)}`));
    for (let start = 0; start < keys.length; start += R2_DELETE_BATCH_SIZE) await bucket.delete(keys.slice(start, start + R2_DELETE_BATCH_SIZE));
  }
  await db.prepare(`DELETE FROM partner_releases WHERE ${column} = ?`).bind(id).run();
  const partnerColumn = column === "publisher_space_id" ? "partner_space_id" : "partner_tenant_id";
  const clientColumn = column === "publisher_space_id" ? "client_space_id" : "client_tenant_id";
  await db.prepare(`DELETE FROM partner_client_alerts WHERE link_id IN (SELECT id FROM partner_clients WHERE ${partnerColumn} = ? OR ${clientColumn} = ?)`).bind(id, id).run();
  await db.prepare(`DELETE FROM partner_clients WHERE ${partnerColumn} = ? OR ${clientColumn} = ?`).bind(id, id).run();
  await db.prepare(`DELETE FROM partner_accounts WHERE ${column === "publisher_space_id" ? "space_id" : "tenant_id"} = ?`).bind(id).run();
}

export async function eraseSpaceD1Records(db: D1Database, spaceId: string, bucket?: R2Bucket, tenantId?: string): Promise<void> {
  await eraseSandboxWorkspaceBlobs(db, bucket, { spaceId, ...(tenantId ? { tenantId } : {}) });
  await erasePartnerReleases(db, bucket, "publisher_space_id", spaceId);
  await queueSandboxProviderDeletions(db, { spaceId, ...(tenantId ? { tenantId } : {}) });
  // Children precede parents where the migrations declare foreign keys.
  await db.batch([
    db.prepare(`DELETE FROM sandbox_allocations WHERE computer_id IN (SELECT id FROM sandbox_computers WHERE space_id = ?)
      AND id NOT IN (SELECT allocation_id FROM sandbox_provider_deletion_operations WHERE status NOT IN ('confirmed_deleted','retained'))`).bind(spaceId),
    db.prepare("DELETE FROM sandbox_executions WHERE computer_id IN (SELECT id FROM sandbox_computers WHERE space_id = ?)").bind(spaceId),
    db.prepare("DELETE FROM sandbox_operations WHERE computer_id IN (SELECT id FROM sandbox_computers WHERE space_id = ?)").bind(spaceId),
    db.prepare("DELETE FROM sandbox_workspace_publication_blobs WHERE publication_id IN (SELECT id FROM sandbox_publications WHERE filesystem_id IN (SELECT id FROM sandbox_filesystems WHERE space_id = ?))").bind(spaceId),
    db.prepare("DELETE FROM sandbox_publications WHERE filesystem_id IN (SELECT id FROM sandbox_filesystems WHERE space_id = ?)").bind(spaceId),
    db.prepare("DELETE FROM sandbox_workspace_snapshot_entries WHERE snapshot_id IN (SELECT id FROM sandbox_workspace_snapshots WHERE filesystem_id IN (SELECT id FROM sandbox_filesystems WHERE space_id = ?))").bind(spaceId),
    db.prepare("DELETE FROM sandbox_workspace_blobs WHERE filesystem_id IN (SELECT id FROM sandbox_filesystems WHERE space_id = ?)").bind(spaceId),
    db.prepare("DELETE FROM sandbox_workspace_snapshots WHERE filesystem_id IN (SELECT id FROM sandbox_filesystems WHERE space_id = ?)").bind(spaceId),
    db.prepare("DELETE FROM sandbox_grants WHERE tenant_id IN (SELECT tenant_id FROM sandbox_computers WHERE space_id = ?) AND (computer_id IN (SELECT id FROM sandbox_computers WHERE space_id = ?) OR filesystem_id IN (SELECT id FROM sandbox_filesystems WHERE space_id = ?))").bind(spaceId, spaceId, spaceId),
    db.prepare("UPDATE sandbox_usage_events SET computer_id=NULL,execution_id=NULL,connection_id=NULL WHERE tenant_id IN (SELECT tenant_id FROM sandbox_computers WHERE space_id=?) AND computer_id IN (SELECT id FROM sandbox_computers WHERE space_id=?)").bind(spaceId, spaceId),
    db.prepare("DELETE FROM assistant_agentmail_event_receipts WHERE account_id IN (SELECT id FROM assistant_agentmail_accounts WHERE space_id = ?)").bind(spaceId),
    db.prepare("DELETE FROM assistant_agentmail_sends WHERE connection_id IN (SELECT id FROM assistant_agentmail_accounts WHERE space_id = ?)").bind(spaceId),
    db.prepare("DELETE FROM assistant_agentport_event_receipts WHERE account_id IN (SELECT agentport_account_id FROM assistant_agentmail_accounts WHERE space_id = ?)").bind(spaceId),
  ]);
  // 11.G2: export zips live in a bucket only the Spaces worker has, so its sweep deletes them: expire them now.
  await db.prepare("UPDATE data_export_jobs SET status = 'ready', expires_at = '1970-01-01T00:00:00.000Z' WHERE space_id = ? AND r2_key IS NOT NULL")
    .bind(spaceId).run();
  await db.prepare("DELETE FROM data_export_jobs WHERE space_id = ? AND r2_key IS NULL").bind(spaceId).run();
  await db.batch(SPACE_ERASURE_TABLES.map((table) =>
    db.prepare(`DELETE FROM ${table} WHERE space_id = ?`).bind(spaceId)
  ));
  // Pending Knowledge cache/document cleanup is resumed by the scheduled reconciler after
  // whole-Space erasure. Completed operation receipts contain no remaining external work.
  await db.prepare("DELETE FROM kb_document_deletion_operations WHERE space_id=? AND state='complete'")
    .bind(spaceId).run();
  await db.prepare(`DELETE FROM sandbox_computers WHERE space_id=?
    AND id NOT IN (SELECT computer_id FROM sandbox_provider_deletion_operations WHERE status NOT IN ('confirmed_deleted','retained'))`).bind(spaceId).run();
  await db.prepare(`DELETE FROM sandbox_filesystems WHERE space_id=?
    AND NOT EXISTS (SELECT 1 FROM sandbox_computers c WHERE c.filesystem_id=sandbox_filesystems.id)`).bind(spaceId).run();
}

/** Retain financial/audit records, but remove tenant login, notification, API, and registry state. */
export async function eraseOrgOperationalRecords(db: D1Database, orgId: string, bucket?: R2Bucket): Promise<void> {
  await eraseSandboxWorkspaceBlobs(db, bucket, { tenantId: orgId });
  await erasePartnerReleases(db, bucket, "publisher_tenant_id", orgId);
  await queueSandboxProviderDeletions(db, { tenantId: orgId });
  await db.batch([
    db.prepare("DELETE FROM org_members WHERE org_id = ?").bind(orgId),
    db.prepare("DELETE FROM api_keys WHERE org_id = ?").bind(orgId),
    db.prepare("DELETE FROM account_deletions WHERE tenant_id = ?").bind(orgId),
    // Remove tenant-keyed request material and records that are not reliably space-cascaded.
    db.prepare("DELETE FROM idempotency_keys WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM eval_results WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM portal_domains WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM space_provisioning_leases WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM marketplace_reviews WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM marketplace_forks WHERE tenant_id = ?").bind(orgId),
    db.prepare(
      `UPDATE marketplace_listings
       SET status = 'archived', author_name = 'Erased publisher',
           name = 'Unavailable listing', description = 'This listing is no longer available.',
           long_description = NULL, tags_json = '[]', preview_config_json = NULL, embedding_json = NULL,
           reviewed_by = NULL, review_note = NULL, conformance_artifact_json = NULL,
           conformance_certificate_json = NULL, developer_user_id = NULL,
           ls_license_provisioning_token = NULL, ls_license_provisioning_started_at = NULL
       WHERE tenant_id = ?`,
    ).bind(orgId),
    db.prepare("DELETE FROM developer_partner_profiles WHERE user_id IN (SELECT id FROM users WHERE org_id = ?)").bind(orgId),
    // The queue has already accepted the request before the workflow can start. Once erasure
    // begins, remove the retry payload too; it contains the owner's ID and free-text reason.
    db.prepare("DELETE FROM gdpr_erasure_outbox WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM assistant_agentmail_operations WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM assistant_agentmail_pods WHERE tenant_id = ?").bind(orgId),
    // Sandbox credentials and execution history are tenant-owned. Child records are removed
    // before computers/filesystems so foreign keys remain valid even when cascades are off.
    db.prepare(`DELETE FROM sandbox_allocations WHERE computer_id IN (SELECT id FROM sandbox_computers WHERE tenant_id = ?)
      AND id NOT IN (SELECT allocation_id FROM sandbox_provider_deletion_operations WHERE status NOT IN ('confirmed_deleted','retained'))`).bind(orgId),
    db.prepare("DELETE FROM sandbox_executions WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM sandbox_operations WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM sandbox_workspace_publication_blobs WHERE publication_id IN (SELECT id FROM sandbox_publications WHERE tenant_id = ?)").bind(orgId),
    db.prepare("DELETE FROM sandbox_publications WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM sandbox_workspace_snapshot_entries WHERE snapshot_id IN (SELECT id FROM sandbox_workspace_snapshots WHERE tenant_id = ?)").bind(orgId),
    db.prepare("DELETE FROM sandbox_workspace_blobs WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM sandbox_workspace_snapshots WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM sandbox_grants WHERE tenant_id = ?").bind(orgId),
    // Provider meter detail goes with the tenant; settled charges stay in usage_events and
    // invoices (ruling 2026-12-14, docs/quality/erasure-table-classification-2026-12-13.md).
    db.prepare("DELETE FROM sandbox_usage_events WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM sandbox_computers WHERE tenant_id = ? AND id NOT IN (SELECT computer_id FROM sandbox_provider_deletion_operations WHERE status NOT IN ('confirmed_deleted','retained'))").bind(orgId),
    db.prepare("UPDATE sandbox_connections SET credential_ciphertext=NULL,credential_iv=NULL WHERE tenant_id=? AND id NOT IN (SELECT connection_id FROM sandbox_provider_deletion_operations WHERE status NOT IN ('confirmed_deleted','retained'))").bind(orgId),
    // A connection is kept only while a provider deletion that needs it is still open. A
    // "retained" operation has no provider identity to delete, so it is terminal here as it is
    // for allocations.
    db.prepare("DELETE FROM sandbox_connections WHERE tenant_id = ? AND id NOT IN (SELECT connection_id FROM sandbox_provider_deletion_operations WHERE status NOT IN ('confirmed_deleted','retained'))").bind(orgId),
    db.prepare("DELETE FROM builder_api_key_index WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM service_accounts WHERE tenant_id = ?").bind(orgId),
    // OAuth grants must be removed before AgentPort developer and organization identity rows.
    db.prepare("DELETE FROM agentport_oauth_codes WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_oauth_tokens WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_oauth_refresh_tokens WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_oauth_clients WHERE owner_tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_api_keys WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_developers WHERE tenant_id = ?").bind(orgId),
    // AgentPort registry rows are tenant-owned operational data. Delete dependents before
    // principals/services/accounts so no identity, event payload reference, or access grant
    // survives an organization erasure.
    db.prepare("DELETE FROM agentport_activity_leases WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_event_deliveries WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_account_dependencies WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_account_grants WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_email_sends WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_email_accounts WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_usage_records WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_capability_handles WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_apps WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_event_subscriptions WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_events WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_action_receipts WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_channel_message_refs WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_threads WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_trusted_senders WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_channels WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_issued_credentials WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_identity_keys WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_accounts WHERE tenant_id = ? AND parent_account_id IS NOT NULL").bind(orgId),
    db.prepare("DELETE FROM agentport_accounts WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_agents WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_principals WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_service_manifests WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_provider_auth WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM agentport_services WHERE tenant_id = ?").bind(orgId),
    // Remove only the AgentPort tenant created for Naelao's managed identity. Independently
    // registered AgentPort organizations retain their own lifecycle and are not erased here.
    db.prepare("DELETE FROM agentport_organizations WHERE id = ? AND owner_developer_id = ?").bind(orgId, `platform-managed:${orgId}`),
    db.prepare("DELETE FROM password_reset_tokens WHERE product_space_id IN (SELECT id FROM products WHERE tenant_id = ?)").bind(orgId),
    db.prepare("DELETE FROM email_verification_tokens WHERE product_space_id IN (SELECT id FROM products WHERE tenant_id = ?)").bind(orgId),
    db.prepare("DELETE FROM product_end_users WHERE product_space_id IN (SELECT id FROM products WHERE tenant_id = ?)").bind(orgId),
    db.prepare("DELETE FROM notifications WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM assistant_sessions WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM web_push_subscriptions WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM notification_preferences WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM approval_email_queue WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM do_registry WHERE tenant_id = ?").bind(orgId),
    db.prepare("DELETE FROM account_usage_windows WHERE org_id = ?").bind(orgId),
    db.prepare("DELETE FROM credit_settings WHERE org_id = ?").bind(orgId),
    db.prepare("DELETE FROM credit_account_settings WHERE org_id = ?").bind(orgId),
    db.prepare("DELETE FROM published_pages WHERE tenant_id = ?").bind(orgId),
    // Tenant-keyed outboxes and delivery receipts (erasure-table-policy.ts).
    ...TENANT_ERASURE_TABLES.map((table) => db.prepare(`DELETE FROM ${table} WHERE tenant_id = ?`).bind(orgId)),
    db.prepare("DELETE FROM space_type_tools WHERE tenant_id = ?").bind(orgId),
    // Keep the data-rights audit trail while removing subject identifiers and cancelling open work.
    db.prepare("UPDATE gdpr_requests SET subject_id = 'erased', subject_email = NULL, status = CASE WHEN status = 'pending' THEN 'cancelled' ELSE status END, updated_at = datetime('now') WHERE tenant_id = ?").bind(orgId),
    // Earnings rows reference these subscriptions; preserve financial history while stopping renewals.
    db.prepare("UPDATE template_subscriptions SET status = 'cancelled', updated_at = datetime('now') WHERE space_id IN (SELECT id FROM spaces WHERE tenant_id = ?)").bind(orgId),
    // Products no longer share their lifecycle with backing Spaces after the registry cutover.
    // Sanitize the first-party Product row directly so erasure does not depend on old triggers.
    db.prepare("UPDATE products SET name = 'Erased space', config_json = '{}', status = 'deleted', suspension_reason = 'erasure', updated_at = datetime('now') WHERE tenant_id = ?").bind(orgId),
    db.prepare("UPDATE spacetypes SET name = 'Erased SpaceType', description = NULL, schema_json = '{}', status = 'archived' WHERE org_id = ?").bind(orgId),
    db.prepare("UPDATE spaces SET name = 'Erased space', config_json = '{}', created_by = NULL, status = 'deleted', suspension_reason = 'erasure', updated_at = datetime('now') WHERE tenant_id = ?").bind(orgId),
    db.prepare("UPDATE users SET org_id = NULL WHERE org_id = ?").bind(orgId),
    db.prepare("UPDATE orgs SET name = 'Erased organization', owner_id = 'system-erasure', status = 'erased' WHERE id = ?").bind(orgId),
  ]);
  await db.prepare(`DELETE FROM sandbox_filesystems WHERE tenant_id=?
    AND NOT EXISTS (SELECT 1 FROM sandbox_computers c WHERE c.filesystem_id=sandbox_filesystems.id)`).bind(orgId).run();
}

/**
 * Remove the organization's Naelao Email data (D-064). The email worker deletes one bounded page
 * per call (R2 objects first, then rows), so loop until it reports completion. Without the
 * binding, refuse only when the org actually has email data, so the workflow retries rather than
 * reporting an incomplete erasure as done.
 */
export async function eraseNaelaoEmailForOrg(input: {
  db: D1Database; emailWorker?: Pick<Fetcher, "fetch">; platformSecret: string; orgId: string; maxRounds?: number;
}): Promise<{ rounds: number; objectsDeleted: number }> {
  if (!input.emailWorker) {
    const present = await input.db.prepare("SELECT 1 AS present FROM nemail_tenants WHERE org_id=? LIMIT 1").bind(input.orgId).first();
    if (present) throw new Error("naelao_email_erasure_unavailable");
    return { rounds: 0, objectsDeleted: 0 };
  }
  let objectsDeleted = 0;
  for (let round = 1; round <= (input.maxRounds ?? 200); round++) {
    const response = await traced(input.emailWorker).fetch(await signInternalRequest(new Request("https://email.internal/internal/v1/erasure/org", {
      method: "POST", headers: { "x-naelao-tenant-id": input.orgId,
        "x-naelao-internal-token": await mintInternalToken(input.platformSecret, input.orgId) },
    }), input.platformSecret));
    if (!response.ok) throw new Error(`Naelao Email erasure failed with status ${response.status}`);
    const body = await readBoundedResponseJson<{ data?: { complete?: boolean; objectsDeleted?: number } }>(response, 4_096);
    objectsDeleted += body.data?.objectsDeleted ?? 0;
    if (body.data?.complete === true) return { rounds: round, objectsDeleted };
  }
  throw new Error("naelao_email_erasure_incomplete");
}

/** Claim the post-delay deletion exactly once; cancellation and duplicate workflows lose this CAS. */
export async function claimErasureRequest(
  db: Pick<D1Database, "prepare">,
  tenantId: string,
  requestedBy: string,
  requestId: string,
): Promise<boolean> {
  const result = await db.prepare(
    `UPDATE gdpr_requests SET status = 'processing', updated_at = datetime('now')
     WHERE id = ? AND tenant_id = ? AND requested_by = ? AND request_type = 'erasure' AND status = 'pending'
       AND EXISTS (SELECT 1 FROM orgs WHERE id = ? AND status = 'suspended' AND suspension_reason = 'erasure')`,
  ).bind(requestId, tenantId, requestedBy, tenantId).run();
  return result.meta.changes === 1;
}

export async function anonymizeOrgUsers(db: D1Database, orgId: string): Promise<void> {
  await db.prepare(
    "DELETE FROM builder_password_reset_tokens WHERE user_id IN (SELECT id FROM users WHERE org_id = ?)",
  ).bind(orgId).run();
  await db.prepare(
    `UPDATE users
     SET email = 'erased-' || id || '@deleted.invalid', password_hash = NULL,
         last_login_at = NULL, status = 'erased', preferred_language = NULL
     WHERE org_id = ?`
  ).bind(orgId).run();
}

function documentPrefix(spaceId: string, projectId: string | null, documentId: string): string {
  return `kb/${spaceId}/${projectId ?? "_space"}/${documentId}/`;
}

function autoragKey(spaceId: string, projectId: string | null, documentId: string): string {
  return `autorag/${spaceId}/${projectId ?? "_space"}/${documentId}.md`;
}

export async function deleteR2Prefix(bucket: R2Bucket, prefix: string): Promise<void> {
  let cursor: string | undefined;
  const seenCursors = new Set<string>();
  do {
    const listed = await bucket.list(cursor === undefined ? { prefix, limit: 1000 } : { prefix, cursor, limit: 1000 });
    for (let start = 0; start < listed.objects.length; start += R2_DELETE_BATCH_SIZE) {
      await Promise.all(listed.objects.slice(start, start + R2_DELETE_BATCH_SIZE).map(({ key }) => bucket.delete(key)));
    }
    if (!listed.truncated) return;
    const nextCursor = listed.cursor;
    if (!nextCursor || seenCursors.has(nextCursor)) throw new Error("R2 erasure returned a missing or repeated cursor");
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  } while (cursor !== undefined);
}

/** Remove artifacts and workspace files stored outside the Knowledge bucket. */
export async function eraseSpaceR2Resources(
  tenantId: string,
  spaceId: string,
  artifactBucket: R2Bucket,
  repositoryBucket: R2Bucket,
  workspaceBucket: R2Bucket,
  extraWorkspaceKeys: string[] = [],
): Promise<void> {
  await eraseSpaceR2Prefixes(tenantId, spaceId, artifactBucket, repositoryBucket, workspaceBucket);
  await eraseTenantExportKeys(tenantId, workspaceBucket, extraWorkspaceKeys);
}

export async function eraseSpaceR2Prefixes(
  tenantId: string,
  spaceId: string,
  artifactBucket: R2Bucket,
  repositoryBucket: R2Bucket,
  workspaceBucket: R2Bucket,
): Promise<void> {
  await deleteR2Prefix(artifactBucket, `${tenantId}/${spaceId}/`);
  await deleteR2Prefix(repositoryBucket, `repositories/${tenantId}/${spaceId}/`);
  await deleteR2Prefix(workspaceBucket, `spaces/${spaceId}/`);
  // The unified workspace store is tenant/project scoped and does not live below spaces/{id}/.
  // Remove its manifests, canonical content, staged uploads, and branch artifacts with the same
  // space erasure operation while preserving every sibling space in the tenant.
  await deleteR2Prefix(workspaceBucket, `workspace-v1/${tenantId}/${spaceId}/`);
  // Encrypted SpaceDO archives are still personal data. The local SpaceDO tombstone is written
  // first by the workflow so an interrupted R2 sweep cannot make an old archive restorable.
  await deleteR2Prefix(workspaceBucket, `space-archives/${tenantId}/${spaceId}/`);
}

/** Tombstone and purge the exact SpaceDO after workspace project enumeration is complete. */
export async function eraseSpaceDurableState(input: {
  tenantId: string;
  spaceId: string;
  requestId: string;
  platformSecret: string;
  spacesWorker: Fetcher;
}): Promise<{ replayed: boolean }> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.tenantId) ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(input.spaceId) ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(input.requestId)) {
    throw new Error("Invalid SpaceDO erasure scope");
  }
  const token = await mintInternalToken(input.platformSecret, input.tenantId);
  const response = await traced(input.spacesWorker).fetch(await signInternalRequest(new Request(
    `http://spaces/internal/tenant/${encodeURIComponent(input.tenantId)}/spaces/${encodeURIComponent(input.spaceId)}/data-erasure`,
    { method: "DELETE", headers: { "content-type": "application/json", "x-naelao-tenant-id": input.tenantId, "x-naelao-internal-token": token },
      body: JSON.stringify({ request_id: input.requestId }) },
  ), input.platformSecret));
  if (!response.ok) throw new Error(`SpaceDO erasure failed with status ${response.status}`);
  const result = await readBoundedResponseJson<{ erased?: unknown; tenant_id?: unknown; space_id?: unknown; request_id?: unknown; replayed?: unknown }>(response, 8 * 1024);
  if (result.erased !== true || result.tenant_id !== input.tenantId || result.space_id !== input.spaceId || result.request_id !== input.requestId) {
    throw new Error("SpaceDO erasure returned an invalid receipt");
  }
  return { replayed: result.replayed === true };
}

export async function eraseTenantExportKeys(
  tenantId: string,
  workspaceBucket: R2Bucket,
  keys: string[],
): Promise<void> {
  const exportPrefix = `conformance-jobs/${tenantId}/`;
  if (keys.some((key) => !key.startsWith(exportPrefix) || key.includes("..") || key.includes("\\"))) {
    throw new Error("Invalid tenant-scoped erasure object key");
  }
  for (let offset = 0; offset < keys.length; offset += R2_DELETE_BATCH_SIZE) {
    await workspaceBucket.delete(keys.slice(offset, offset + R2_DELETE_BATCH_SIZE));
  }
}

export function validateBlueprintExportKey(tenantId: string, exportId: string, artifactKey: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(tenantId) || tenantId.includes("..") ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(exportId) || exportId.includes("..")) {
    throw new Error("Invalid blueprint export identifier during erasure");
  }
  const expected = `conformance-jobs/${tenantId}/${exportId}.json`;
  if (artifactKey !== expected) throw new Error("Blueprint export key does not match its scoped record");
  return expected;
}

function validatedChunkCount(value: number | null): number {
  if (value === null) return 0;
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_DOCUMENT_CHUNKS) {
    throw new Error("Invalid knowledge document chunk count during erasure");
  }
  return value;
}

/** Delete every project-scoped object and vector for the supplied space documents. */
export async function eraseSpaceKnowledgeResources(
  spaceId: string,
  documents: ErasureDocument[],
  bucket: R2Bucket,
  vectors: VectorizeIndex,
): Promise<void> {
  for (const document of documents) {
    await eraseSpaceKnowledgeDocumentResources(spaceId, document, bucket, vectors);
  }
  await eraseSpaceKnowledgePrefixes(spaceId, bucket);
}

export async function eraseSpaceKnowledgeDocumentResources(
  spaceId: string,
  document: ErasureDocument,
  bucket: R2Bucket,
  vectors: VectorizeIndex,
): Promise<void> {
  const count = validatedChunkCount(document.chunk_count);
  await deleteR2Prefix(bucket, documentPrefix(spaceId, document.project_id, document.id));
  await bucket.delete(autoragKey(spaceId, document.project_id, document.id));
  for (let start = 0; start < count; start += R2_DELETE_BATCH_SIZE) {
    const end = Math.min(start + R2_DELETE_BATCH_SIZE, count);
    const ids = Array.from({ length: end - start }, (_, offset) => `${document.id}_chunk_${start + offset}`);
    await vectors.deleteByIds(ids);
  }
}

export async function eraseSpaceKnowledgePrefixes(spaceId: string, bucket: R2Bucket): Promise<void> {
  // Remove leftovers from partially indexed or pre-project-scope documents as well.
  await deleteR2Prefix(bucket, `kb/${spaceId}/`);
  await deleteR2Prefix(bucket, `autorag/${spaceId}/`);
}

/** Rotate cache generations through the owning Worker so a suspended Space's cached answers
 * become unreachable before the whole-Space D1 erasure. A large cache may retain expired KV
 * payloads until their configured TTL; the worker reports that separate cleanup boundary. */
export async function invalidateSpaceKnowledgeCaches(input: {
  tenantId: string;
  spaceId: string;
  requestId: string;
  platformSecret: string;
  knowledgeWorker: Fetcher;
}): Promise<{ cleanupPending: boolean; status: "not_started" | "pending" | "complete" }> {
  const token = await mintInternalToken(input.platformSecret, input.tenantId);
  const response = await traced(input.knowledgeWorker).fetch(await signInternalRequest(new Request(
    `http://knowledge-worker/internal/semantic-cache?spaceId=${encodeURIComponent(input.spaceId)}&requestId=${encodeURIComponent(input.requestId)}`,
    { method: "DELETE", headers: { "x-naelao-tenant-id": input.tenantId, "x-naelao-internal-token": token } },
  ), input.platformSecret));
  if (!response.ok) throw new Error(`Knowledge cache erasure failed with status ${response.status}`);
  const result = await readBoundedResponseJson<{ cleanup_pending?: unknown; cache_cleanup_status?: unknown }>(response, 8 * 1024);
  const status = result.cache_cleanup_status;
  if (status !== "not_started" && status !== "pending" && status !== "complete") {
    throw new Error("Knowledge cache erasure returned an invalid cleanup status");
  }
  return { cleanupPending: result.cleanup_pending === true, status };
}
