/**
 * Space Provisioner Queue Worker (spec §62) — handles space_provision and space_deprovision.
 *
 * 10-step transactional provisioner (authoritative per spec byte ~899k):
 *   1. Mark DB as provisioning + write KV cache
 *   2. Load manifest from SpaceTypeRegistryDO (KV-cached 1h via SPACES_WORKER)
 *   3. Instantiate declared platform DOs
 *   4. Initialize R2 prefixes from manifest
 *   5. SpaceDO init hook (space-type-specific initialization)
 *   6. Deploy external portal (if declared in manifest)
 *   7. Call custom lifecycle.provisionerWorker (for future non-Naelao types — no-op for Launchpad)
 *   8. Install SpaceType agents (4 R2 config files per agent) + register index in SpaceDO
 *   9. Record install in SpaceTypeRegistryDO + flip space to 'active'
 *
 * On any failure: rollbackSpace undoes the steps in the partial provisioned list. A step is listed before its
 * first write, so every cleanup treats "already absent" as success.
 */

import { errorLabel } from "@naelao/http";
import { Hono } from "hono";
import { errorResponse, requestId, mintInternalToken, readBoundedResponseJson, readBoundedResponseText, signInternalRequest, signingFetcher } from "@naelao/http";
import {
  writeAgentConfig,
  DEFAULT_NAELAO_AGENT,
  createRemoteAgentConfigLockGateway,
} from "../../agents/src/script-engine/index.js";
import { seedSpaceBot } from "../../agents/src/launchpad/bootstrap.js";
import type { NaelaoSpaceTypeManifestV2 } from "../../spaces/src/do/SpaceTypeRegistryDO.js";
import { resolveTenancy } from "../../spaces/src/do/SpaceTypeRegistryDO.js";
import { type ProvisionMessage } from "./message-contract.js";
import { handleProvisionQueueMessage } from "./queue-message-handler.js";
import { isProvisionableManifest } from "./manifest-contract.js";
import { mayStartProvisioning } from "./provisioning-state.js";
import { callCustomProvisioner, deleteAgentDefinitions, deletePortalRoute, recordCleanupFailure, retryCleanupOutbox, runCleanupTask, type CleanupStep } from "./cleanup-outbox.js";
import { claimProvisionLease, ProvisionLeaseBusyError, releaseProvisionLease } from "./provisioning-lease.js";
import { traced, traceHandlers, entryTrace, runWithTrace } from "../../../packages/tracing/src/index.js";

export { callCustomProvisioner };

async function responseErrorDetail(response: Response): Promise<string> {
  return (await readBoundedResponseText(response, 8 * 1024).catch(() => "")).slice(0, 500);
}

export interface Env {
  ENVIRONMENT: string;
  PLATFORM_SECRET: string;
  PLATFORM_DB: D1Database;
  SPACES_KV: KVNamespace;
  /** Service binding to naelao-spaces (manifest lookup + SpaceDO proxy + install record). */
  SPACES_WORKER: Fetcher;
  /** Skill library / agent-config R2 bucket (script-first engine). */
  SCRIPTS_R2: R2Bucket;
  /** Workspace R2 bucket for the external portal slug→spaceId KV route. */
  PORTAL_KV?: KVNamespace;
  /** Service binding to naelao-agents for the shared agent-config lock gateway. */
  AGENTS_WORKER?: Fetcher;
}

function validateEnv(env: Env): void {
  if (!env.PLATFORM_SECRET) throw new Error("Missing required secret: PLATFORM_SECRET");
}

// ── Manifest loader (step 2) ─────────────────────────────────────────────────

async function loadManifest(
  spaceTypeId: string,
  env: Env,
  tenantId: string
): Promise<NaelaoSpaceTypeManifestV2 | null> {
  const resp = await traced(env.SPACES_WORKER).fetch(
    await signInternalRequest(new Request(`http://spaces-worker/internal/space-types/${spaceTypeId}`, {
      headers: {
        "x-naelao-tenant-id": tenantId,
        "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, tenantId),
      },
    }), env.PLATFORM_SECRET)
  );
  if (!resp.ok) return null;
  const manifest = await readBoundedResponseJson<unknown>(resp, 1024 * 1024).catch(() => null);
  return isProvisionableManifest(manifest, spaceTypeId) ? manifest : null;
}

// ── Step 9: Install SpaceType agents ────────────────────────────────────────

export async function installLaunchpadAgents(
  spaceId: string,
  tenantId: string,
  _templateId: string | string[] | undefined,
  manifest: NaelaoSpaceTypeManifestV2,
  env: Env
): Promise<void> {
  // Every Space gets the same general Naelao agent. Product behavior is installed through
  // Space Templates and scoped extensions rather than fixed Launchpad personas or business tools.
  const lockHeaders = {
    "x-naelao-tenant-id": spaceId,
    "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, spaceId),
  };
  // Provisioning is a multi-file write and must fail closed if the shared lock service binding
  // is absent. It is never acceptable to install an agent bundle without its mutex.
  if (!env.AGENTS_WORKER) throw new Error("agent_config_lock_unavailable");
  const lockGateway = createRemoteAgentConfigLockGateway(signingFetcher(env.AGENTS_WORKER, env.PLATFORM_SECRET) as unknown as Fetcher, lockHeaders, spaceId);
  await writeAgentConfig(
    env.SCRIPTS_R2,
    spaceId,
    DEFAULT_NAELAO_AGENT.agentId,
    DEFAULT_NAELAO_AGENT.config,
    { lockGateway, holderId: crypto.randomUUID() },
  );
  await registerAgentIndex(spaceId, tenantId, DEFAULT_NAELAO_AGENT.agentId, "Naelao Agent", "Naelao Space Assistant", null, manifest.id, env);




}

async function registerAgentIndex(
  spaceId: string,
  tenantId: string,
  agentId: string,
  name: string,
  description: string,
  templateId: string | null,
  spaceTypeId: string,
  env: Env,
): Promise<void> {
  const response = await traced(env.SPACES_WORKER).fetch(await signInternalRequest(new Request(
    `http://spaces-worker/spaces/${encodeURIComponent(spaceId)}/agent-definitions`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-naelao-tenant-id": tenantId,
        "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, tenantId),
      },
      body: JSON.stringify({
        id: `${spaceId}:${agentId}`,
        space_id: spaceId,
        name,
        description,
        config: { agent_id: agentId, config_path: `spaces/${spaceId}/agents/${agentId}/`, spacetype_id: spaceTypeId, template_id: templateId },
      }),
    },
  ), env.PLATFORM_SECRET));
  if (!response.ok) throw new Error(`agent_index_registration_failed:${await responseErrorDetail(response)}`);
}

export async function seedOwnerMember(env: Env, spaceId: string, tenantId: string, userId: string): Promise<boolean> {
  // Older queued provision messages can still omit the creator. Do not make an unscoped
  // membership request or turn that legacy shape into a provisioning failure.
  if (!userId) return false;
  const response = await traced(env.SPACES_WORKER).fetch(await signInternalRequest(new Request(
    `http://spaces-worker/spaces/${encodeURIComponent(spaceId)}/members`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-naelao-tenant-id": tenantId,
        "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, tenantId),
      },
      body: JSON.stringify({ space_id: spaceId, user_id: userId, role: "owner" }),
    },
  ), env.PLATFORM_SECRET));
  if (!response.ok) console.warn(`[provisioner] owner member seed failed for ${spaceId}: status=${response.status}`);
  return response.ok;
}

/**
 * §A1.17 Phase G, revised per explicit user direction: seed a FULLY AUTONOMOUS ("yolo")
 * assistant_policy default for a new Launchpad space — the business-builder assistant is meant
 * to be able to do anything on the owner's behalf out of the box, the same way a hired operator
 * would act without asking permission for every step. The prior default was the "guided" pairing
 * (always_ask + a read-only auto_approved_actions allowlist); that allowlist is still stored here
 * (harmless under yolo, since yolo ignores it) so a business that later dials autonomy back down
 * to `gate_unless_listed` lands on a sensible read-only allowlist rather than an empty one. The
 * owner can flip back to any of the four approval modes any time via the existing
 * PATCH /assistant-policy endpoint (Dashboard's Assistant tab, or the shell's Config side-panel).
 * Best-effort: a failed seed logs and does not fail provisioning (same posture as seedOwnerMember)
 * — fetchAssistantPolicy's own fail-closed default (always_ask, no auto-approved actions) is a
 * safe fallback if this never lands, so a seeding failure degrades to MORE cautious, never less.
 */

// ── 10-step transactional provisioner ───────────────────────────────────────

type SpaceProvisionMessage = Extract<ProvisionMessage, { type: "space_provision" }>;
type SpaceDeprovisionMessage = Extract<ProvisionMessage, { type: "space_deprovision" }>;

/** D21.M2.1: what a successful provision did. Also stored as the `space.provisioned` audit row. */
export interface ProvisionReceipt {
  spaceId: string;
  tenantId: string;
  spaceTypeId: string;
  manifestVersion: string;
  steps: string[];
  provisionedAt: string;
}

/** Returns a receipt when this call activated the Space, and nothing when there was nothing to do. */
export async function provisionSpace(msg: SpaceProvisionMessage, env: Env): Promise<ProvisionReceipt | undefined> {
  const { spaceId, tenantId, spaceTypeId, spaceName, userId } = msg;
  const now = new Date().toISOString();
  const provisioned: string[] = [];
  // Set when the activation reply was lost and the status cannot be read: undoing could destroy a live Space.
  let activationUnknown = false;
  let customProvisionerUrl: string | undefined;

  const current = await env.PLATFORM_DB.prepare(
    `SELECT s.status FROM spaces s
     JOIN orgs o ON o.id = s.tenant_id AND o.status = 'active'
     WHERE s.id = ? AND s.tenant_id = ? AND NOT EXISTS (SELECT 1 FROM products p WHERE p.id = s.id)`
  ).bind(spaceId, tenantId).first<{ status: string }>();
  if (!current || !mayStartProvisioning(current.status)) {
    console.warn(`[provisioner] Ignoring stale provision request for ${spaceId} (status=${current?.status ?? "missing"})`);
    return;
  }

  const leaseToken = crypto.randomUUID();
  const claimed = await claimProvisionLease(env.PLATFORM_DB, spaceId, tenantId, leaseToken).catch(async (error) => {
    // The claim may have landed although the reply was lost; releasing by token cannot touch another attempt's lease.
    await releaseProvisionLease(env.PLATFORM_DB, spaceId, tenantId, leaseToken).catch(() => {});
    throw error;
  });
  if (!claimed) throw new ProvisionLeaseBusyError();

  try {
    // A previous attempt may have completed between the initial read and our lease claim.
    const claimedSpace = await env.PLATFORM_DB.prepare(
      "SELECT status FROM spaces WHERE id = ? AND tenant_id = ? AND NOT EXISTS (SELECT 1 FROM products p WHERE p.id = spaces.id)"
    ).bind(spaceId, tenantId).first<{ status: string }>();
    if (!claimedSpace || !mayStartProvisioning(claimedSpace.status)) return;

    // Preserve an owner-reviewable template marker for queue messages produced by older releases.
    // New producers persist this marker in config_json and no longer put a blueprint on the queue.
    if (msg.blueprintId) {
      await env.PLATFORM_DB.prepare(`UPDATE spaces
        SET config_json=json_set(CASE WHEN json_valid(config_json) THEN config_json ELSE '{}' END,'$.pending_blueprint_id',?)
        WHERE id=? AND tenant_id=?`).bind(msg.blueprintId, spaceId, tenantId).run();
    }

    // Step 1: Mark DB as provisioning + write KV config cache
    const begin = await env.PLATFORM_DB.prepare(
      "UPDATE spaces SET status = 'provisioning', updated_at = ? WHERE id = ? AND tenant_id = ? AND status IN ('provisioning', 'error')"
    ).bind(now, spaceId, tenantId).run();
    if (begin.meta.changes === 0) return;
    await env.SPACES_KV.put(
      `space:${tenantId}:${spaceId}`,
      JSON.stringify({ spaceId, tenantId, spaceTypeId, name: spaceName, status: "provisioning", provisionedAt: now }),
      { expirationTtl: 86400 }
    );
    provisioned.push("db_status");

    // Step 2: Load SpaceType manifest from registry (KV-cached)
    const manifest = await loadManifest(spaceTypeId, env, tenantId);
    if (!manifest) throw new Error(`SpaceType not found or not approved: ${spaceTypeId}`);

    // Step 3: Instantiate declared platform DOs (Launchpad declares none — extensible for future types)
    // Each platformDO entry creates a DO instance addressed as space:{spaceId}:{doType}
    for (const doConfig of manifest.backend.platformDOs) {
      // Platform DOs are addressed via the spaces worker; nothing to do here for Launchpad
      provisioned.push(`platform-do:${doConfig.type}`);
    }

    // Step 4: Initialize R2 workspace prefixes declared in manifest
    // Each multi-write step is recorded before its first write, so a step that fails part-way is rolled back too.
    provisioned.push("r2_prefixes");
    for (const prefix of manifest.backend.r2Prefixes) {
      await env.SCRIPTS_R2.put(
        `spaces/${spaceId}/${prefix}/.keep`,
        "",
        { customMetadata: { initializedAt: Date.now().toString() } }
      );
    }

    // Step 5: SpaceDO init hook (space-type-specific initialization, e.g. default KB categories)
    // We call the spaces worker which proxies to SpaceDO.initSpaceType()
    if (manifest.backend.spaceDoInitHook) {
      // S0.6: this call target has no matching route registered anywhere in the spaces worker
      // (a separate, pre-existing gap — best-effort/non-fatal, so it doesn't block provisioning,
      // but flagging rather than silently leaving it). Fixed the forgeable static header to a
      // real minted token regardless, for consistency with every other provisioner→spaces call.
      const initResp = await traced(env.SPACES_WORKER).fetch(
        await signInternalRequest(new Request(`http://spaces-worker/spaces/${spaceId}/init-spacetype`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-naelao-tenant-id": tenantId,
            "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, tenantId),
          },
          body: JSON.stringify({ spaceTypeId, hook: manifest.backend.spaceDoInitHook }),
        }), env.PLATFORM_SECRET)
      );
      if (!initResp.ok) {
        console.warn(`[provisioner] SpaceDO init hook failed for ${spaceId}: status=${initResp.status}`);
      }
      provisioned.push("spacedo_init_hook");
    }

    // Step 5b: Seed tenancy topology (spec G-Y15). Persist the manifest's tenancy +
    // agency_shell on the D1 spaces row (drives reseller portfolio + sub-space rules)
    // and register the SpaceDO root-space row (the product's space registry, depth 0).
    {
      const tenancy = resolveTenancy(manifest.productConfig);
      const agencyShell = manifest.productConfig?.agencyShell === true;
      await env.PLATFORM_DB.prepare(
        "UPDATE spaces SET tenancy_mode = ?, agency_shell = ? WHERE id = ? AND tenant_id = ?"
      ).bind(tenancy, agencyShell ? 1 : 0, spaceId, tenantId).run();

      const rootResp = await traced(env.SPACES_WORKER).fetch(
        await signInternalRequest(new Request(`http://spaces-worker/spaces/${spaceId}/registry`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-naelao-tenant-id": tenantId,
            "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, tenantId),
          },
          body: JSON.stringify({
            id: spaceId,
            name: spaceName,
            space_type: spaceTypeId,
            tenancy_mode: tenancy,
            agency_shell: agencyShell,
          }),
        }), env.PLATFORM_SECRET)
      );
      if (!rootResp.ok) {
        throw new Error(`root_space_registry_seed_failed: ${await responseErrorDetail(rootResp)}`);
      }
      provisioned.push("space_registry");
    }

    // Step 5c: Register the creator as space_members owner.
    // F-42: the owner member is ESSENTIAL when there's a userId to register — without it the
    // creator can't manage the space they just made. A failure here throws (→ rollback), rather
    // than marking a broken, owner-less space 'active'. A missing userId (a back-compat message
    // or a system-initiated provision with no human creator) legitimately seeds nothing and is
    // NOT an error — seedOwnerMember returns false in both cases, so distinguish them explicitly.
    if (userId) {
      provisioned.push("owner_member");
      if (!(await seedOwnerMember(env, spaceId, tenantId, userId))) {
        throw new Error(`owner member seed failed for ${spaceId} — refusing to activate an owner-less space`);
      }
    }

    // Step 6: Deploy external portal (register slug→spaceId in PORTAL_KV)
    if (manifest.ui.externalPortal?.enabled) {
      const portal = manifest.ui.externalPortal;
      const slug = `${portal.defaultSlug}-${spaceId.slice(0, 8)}`;
      provisioned.push("external_portal");
      if (env.PORTAL_KV) {
        // portal-space first: cleanup reads the slug from it.
        await env.PORTAL_KV.put(`portal-space:${spaceId}`, JSON.stringify({
          slug, templateId: portal.templateId, authModel: portal.authModel,
        }));
        await env.PORTAL_KV.put(`portal-slug:${slug}`, spaceId);
      }
    }

    // Step 7: Custom lifecycle.provisionerWorker (no-op for Launchpad; reserved for future types)
    // Naelao-authored SpaceTypes don't declare provisionerWorkers (they are fully managed here).
    if (manifest.lifecycle.provisionerWorker) {
      const url = manifest.lifecycle.provisionerWorker;
      // Recorded once the URL passed the egress check, before the request: a lost reply is still undone.
      const workerResp = await callCustomProvisioner(url, {
        action: "provision", spaceId, spaceTypeId, tenantId,
      }, fetch, () => { customProvisionerUrl = url; provisioned.push("custom_provisioner"); });
      if (!workerResp.ok) {
        throw new Error(`Custom provisioner worker failed: ${await responseErrorDetail(workerResp)}`);
      }
    }

    // Step 8: Install agents — write 4 R2 config files per agent + register index in SpaceDO.
    // Manifest-driven (WS-6, audit plan): the provisioner no longer names a SpaceType — any
    // manifest that opts in via `backend.scriptAgentsEnabled` gets this step; a manifest that
    // doesn't declare it (the default for a future SpaceType with no script-agent story yet)
    // installs nothing.
    provisioned.push("agents");
    if (manifest.backend.scriptAgentsEnabled) {
      await installLaunchpadAgents(spaceId, tenantId, undefined, manifest, env);
    }

    // Step 8a-bis: every Space gets its Space bot (role='space' project — replaces the old
    // projectless Space Assistant and the "General" landing project). Best-effort: the shell
    // ensures it again on first open.
    if (manifest.backend.scriptAgentsEnabled) {
      const postToSpaces = async (path: string, body: unknown) =>
        traced(env.SPACES_WORKER).fetch(
          await signInternalRequest(new Request(`http://spaces-worker${path}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-naelao-tenant-id": tenantId,
              "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, tenantId),
            },
            body: JSON.stringify(body),
          }), env.PLATFORM_SECRET)
        );
      const getFromSpaces = async (path: string) =>
        traced(env.SPACES_WORKER).fetch(
          await signInternalRequest(new Request(`http://spaces-worker${path}`, {
            headers: {
              "x-naelao-tenant-id": tenantId,
              "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, tenantId),
            },
          }), env.PLATFORM_SECRET)
        );
      provisioned.push("space_bot");
      await seedSpaceBot({ postToSpaces, getFromSpaces }, spaceId);
    }

    // Step 9: Record install in SpaceTypeRegistryDO + flip space to 'active'
    provisioned.push("install_record");
    const installResp = await traced(env.SPACES_WORKER).fetch(
      await signInternalRequest(new Request(`http://spaces-worker/internal/space-types-record-install/${spaceTypeId}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-naelao-tenant-id": tenantId,
          "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, tenantId),
        },
        body: JSON.stringify({ spaceId, version: manifest.version }),
      }), env.PLATFORM_SECRET)
    );
    if (!installResp.ok) {
      throw new Error(`space_type_install_record_failed: ${await responseErrorDetail(installResp)}`);
    }
    // The activation and its receipt commit together, so a receipt exists exactly when the Space is active.
    const receipt: ProvisionReceipt = {
      spaceId, tenantId, spaceTypeId, manifestVersion: manifest.version, steps: [...provisioned], provisionedAt: now,
    };
    const metadata = JSON.stringify({ spaceTypeId, manifestVersion: manifest.version, steps: receipt.steps });
    let activated: number | undefined;
    try {
      const [update] = await env.PLATFORM_DB.batch([
        env.PLATFORM_DB.prepare(
          "UPDATE spaces SET status = 'active', updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'provisioning'"
        ).bind(now, spaceId, tenantId),
        env.PLATFORM_DB.prepare(
          `INSERT OR IGNORE INTO audit_log
             (id, tenant_id, event_type, actor_id, resource_type, resource_id, action, metadata_json, event_data)
           SELECT ?, ?, 'space.provisioned', ?, 'space', ?, 'provision', ?, ? WHERE changes() = 1`
        ).bind(`space-provisioned:${spaceId}`, tenantId, userId || "provisioner", spaceId, metadata, metadata),
      ]);
      activated = update?.meta.changes;
    } catch (error) {
      // The commit may have landed although the reply was lost. An active Space is never rolled back.
      const row = await env.PLATFORM_DB.prepare("SELECT status FROM spaces WHERE id = ? AND tenant_id = ?")
        .bind(spaceId, tenantId).first<{ status: string }>()
        .catch(() => { activationUnknown = true; throw error; });
      if (row?.status !== "active") throw error;
    }
    if (activated === 0) throw new Error("space_status_changed_during_provisioning");
    // Past this point the Space is active; nothing below may fail the provision.
    const cacheKey = `space:${tenantId}:${spaceId}`;
    await env.SPACES_KV.put(
      cacheKey,
      JSON.stringify({ spaceId, tenantId, spaceTypeId, name: spaceName, status: "active", provisionedAt: now }),
      { expirationTtl: 86400 }
    ).catch(async (error) => {
      console.warn(`[provisioner] Could not cache the active status of ${spaceId}:`, errorLabel(error));
      await env.SPACES_KV.delete(cacheKey).catch(() => {});
    });

    // Certified Space Templates stay pending until the Space owner reviews the dependency preview
    // and explicitly approves activation from the Shell. A queued Space provision must never grant
    // extension access or create template projects on the owner's behalf.

    if(msg.userId&&env.AGENTS_WORKER){
      try {
        const stored=await env.PLATFORM_DB.prepare("SELECT config_json FROM spaces WHERE id=? AND tenant_id=?").bind(spaceId,tenantId).first<{config_json:string}>();
        const setting=(JSON.parse(stored?.config_json??"{}") as Record<string,unknown>).assistantEmailProvisioning as Record<string,unknown>|undefined;
        const mode=setting?.defaultMode;
        const emailProvisioningOverride=["none","naelao_managed","user_connected"].includes(String(mode))?{provider:"agentmail",defaultMode:mode,provisionOnCreate:mode==="naelao_managed"}:undefined;
        const response=await traced(env.AGENTS_WORKER).fetch(await signInternalRequest(new Request(`http://agents/spaces/${encodeURIComponent(spaceId)}/assistant-communications`,{method:"POST",headers:{"content-type":"application/json","x-naelao-tenant-id":tenantId,"x-naelao-user-id":msg.userId,"x-naelao-role":"owner","x-naelao-internal-token":await mintInternalToken(env.PLATFORM_SECRET,tenantId)},body:JSON.stringify({action:"identity",...(emailProvisioningOverride?{emailProvisioningOverride}:{})})}), env.PLATFORM_SECRET));if(!response.ok)console.warn(`[provisioner] Assistant identity or template inbox setup deferred: ${response.status}`);
      }
      catch { console.warn("[provisioner] Assistant identity or template inbox setup deferred"); }
    }
    console.log(`[provisioner] Space ${spaceId} (${spaceTypeId}) provisioned successfully`);
    return receipt;
  } catch (err) {
    console.error(`[provisioner] Provisioning failed at: ${provisioned[provisioned.length - 1] ?? "startup"}`, errorLabel(err));
    if (!activationUnknown) {
      await rollbackSpace(spaceId, tenantId, spaceTypeId, provisioned, env, userId, customProvisionerUrl);
    }
    throw err;
  } finally {
    await releaseProvisionLease(env.PLATFORM_DB, spaceId, tenantId, leaseToken).catch((err) => {
      console.error("[provisioner] Failed to release provisioning lease:", errorLabel(err));
    });
  }
}

// ── Rollback (deprovision partial state on failure) ──────────────────────────

export async function rollbackSpace(
  spaceId: string,
  tenantId: string,
  spaceTypeId: string,
  provisioned: string[],
  env: Env,
  userId?: string,
  customProvisionerUrl?: string,
): Promise<void> {
  const has = (step: string) => provisioned.includes(step);
  console.warn(`[provisioner] Rolling back space ${spaceId} — provisioned steps: ${provisioned.join(", ")}`);

  // Each step is isolated: one unavailable store must not prevent cleanup in the others. A failed step is
  // written to the outbox, which the scheduled handler redelivers.
  const cleanup = async (step: CleanupStep, target = "") => {
    const task = { tenantId, spaceId, step, target };
    try { await runCleanupTask(env, task); }
    catch (error) { await recordCleanupFailure(env, task, error); }
  };

  if (has("r2_prefixes")) await cleanup("r2_prefixes");
  if (has("external_portal")) await cleanup("portal");
  await cleanup("scheduled_jobs");

  // WS-8.6: clean SpaceDO-owned rows independently so a failed agent-list call cannot skip
  // owner removal, and a failed individual delete cannot skip later agent definitions.
  if (has("agents")) {
    try {
      for (const failure of await deleteAgentDefinitions(env, tenantId, spaceId)) {
        await recordCleanupFailure(env, { tenantId, spaceId, step: "agent_definition", target: failure.id }, failure.error);
      }
    } catch (error) {
      await recordCleanupFailure(env, { tenantId, spaceId, step: "agent_definitions", target: "" }, error);
    }
  }
  if (has("owner_member") && userId) await cleanup("owner_member", userId);
  if (has("space_bot")) await cleanup("space_bot");
  if (has("install_record")) await cleanup("install_record", spaceTypeId);
  if (has("custom_provisioner") && customProvisionerUrl) await cleanup("custom_provisioner", customProvisionerUrl);

  // Always flip DB to 'error' so the UI can show a failure state. The `spaces` row itself and its
  // `config_json.onboarding` are deliberately KEPT (not deleted) — the row is what lets the
  // builder dashboard show "this space failed to provision" at all; deleting it here would erase
  // the only record that an attempt was made. The SpaceDO root-space registry row is left for the
  // same reason (no existing endpoint removes it, and doing so touches sub-space hierarchy state
  // this pass hasn't audited) — documented as a deferred follow-up, not silently dropped.
  await cleanup("status");
  await cleanup("space_cache");
}

// ── Deprovisioner ────────────────────────────────────────────────────────────

async function deprovisionSpace(msg: SpaceDeprovisionMessage, env: Env): Promise<void> {
  const { spaceId, tenantId } = msg;
  const now = new Date().toISOString();

  // Hide the space and block a stale provisioning retry before deleting external resources.
  // Queue retries can safely repeat the cleanup because each operation is keyed by spaceId.
  await env.PLATFORM_DB.prepare(
    "UPDATE spaces SET status = 'deleted', updated_at = ? WHERE id = ? AND tenant_id = ?"
  ).bind(now, spaceId, tenantId).run();

  // Delete all R2 objects under this space's prefix
  let cursor: string | undefined;
  const prefix = `spaces/${spaceId}/`;
  do {
    const list = await env.SCRIPTS_R2.list(cursor ? { prefix, cursor } : { prefix });
    if (list.objects.length > 0) {
      await env.SCRIPTS_R2.delete(list.objects.map((o) => o.key));
    }
    cursor = list.truncated ? list.cursor : undefined;
  } while (cursor);

  await deletePortalRoute(env, spaceId);

  // The D1 row was marked deleted before cleanup to close the stale-provision race.
  await env.SPACES_KV.delete(`space:${tenantId}:${spaceId}`);
}

// ── Queue handler ────────────────────────────────────────────────────────────

// D21.M2.3: a batch runs with bounded parallelism (at most this many provision/deprovision jobs in
// flight). One message that fails never stops the others: an escaped error is retried for that
// message only.
export const PROVISION_QUEUE_CONCURRENCY = 4;

export async function queue(batch: MessageBatch<ProvisionMessage>, env: Env): Promise<void> {
  const pending = [...batch.messages];
  const worker = async (): Promise<void> => {
    for (let message = pending.shift(); message !== undefined; message = pending.shift()) {
      await runWithTrace(entryTrace(message.body), () => handleProvisionQueueMessage(message, {
        provision: async (body) => { await provisionSpace(body, env); },
        deprovision: (body) => deprovisionSpace(body, env),
      })).catch(() => message.retry());
    }
  };
  const lanes = Math.min(PROVISION_QUEUE_CONCURRENCY, pending.length);
  await Promise.all(Array.from({ length: lanes }, () => worker()));
}

const app = new Hono<{ Bindings: Env }>();
app.use("*", requestId);
app.use("*", async (c, next) => { validateEnv(c.env); await next(); });

app.get("/health", (c) => c.json({ ok: true, service: "provisioner" }));

app.onError((err, c) => errorResponse(err, c.get("requestId") ?? "unknown"));

/** Cron: redeliver rollback cleanup steps that failed (D21.M2.2). */
async function scheduled(_controller: ScheduledController, env: Env): Promise<void> {
  validateEnv(env);
  await retryCleanupOutbox(env);
}

export default traceHandlers({
  fetch: app.fetch,
  scheduled,
  queue: queue as ExportedHandlerQueueHandler<Env>,
}) satisfies ExportedHandler<Env>;
