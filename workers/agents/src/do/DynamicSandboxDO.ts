import { isStagingContainerFixture } from "@naelao/types";
import { applyDurableObjectJurisdiction } from "@naelao/security";
import { mintInternalToken, verifyInternalToken, readBoundedResponseJson } from "@naelao/http";
import { EntitlementsChecker } from "@naelao/entitlements";
import { SandboxRuntimeBase, type ContainerRuntime } from "./SandboxRuntimeBase.js";
import { assertProjectRuntimeCapabilities, eligibleProjectRuntimeImageProfiles, parseApprovedContainerImages, type ContainerInvocationScope,
  type ProjectRuntimeCapability } from "../script-engine/container-policy.js";
import { assertDynamicPlan, DYNAMIC_PROFILES, dynamicCreditsPerHour, dynamicPlanLimits, isDynamicProfile, selectDynamicProfile, type DynamicProfile } from "../script-engine/dynamic-containers.js";
import { recordRuntimeSnapshotRetention, updateRuntimeSnapshotRetention, type RuntimeSnapshotRetentionRecord } from "../workspace/runtime-snapshot-retention.js";
import { createPrivateStateBackup, privateStateBackupConfig, readPrivateStateBackup, readPrivateStateSelection,
  type PrivateStateBackupBindings } from "../workspace/private-state-backup.js";
import { validateWorkspaceScope, type WorkspaceScope } from "../workspace/workspace-contract.js";

interface DynamicBindings {
  ENVIRONMENT?: string;
  QA_SEED_ENABLED?: string;
  PLATFORM_SECRET: string;
  DATA_JURISDICTION?: "eu";
  PLATFORM_DB?: D1Database;
  CONCURRENCY_DO?: DurableObjectNamespace;
  CONTAINER_IMAGE_REGISTRY?: string;
  DYNAMIC_CONTAINER_BASE_PROFILE?: string;
  DYNAMIC_CONTAINER_MAX_INSTANCES?: string;
  DYNAMIC_CONTAINER_SNAPSHOTS_ENABLED?: string;
  DYNAMIC_PRIVATE_STATE_BACKUP_ENABLED?: string;
  DYNAMIC_PRIVATE_STATE_BACKUP_KEY?: string;
  DYNAMIC_PRIVATE_STATE_BACKUP_KEY_VERSION?: string;
  DYNAMIC_PRIVATE_STATE_BACKUP_JURISDICTION?: string;
  DYNAMIC_PRIVATE_STATE_BACKUP_RETENTION_DAYS?: string;
  DYNAMIC_PRIVATE_STATE_BACKUP_QUOTA_BYTES?: string;
  DYNAMIC_PRIVATE_STATE_BACKUP_GLOBAL_R2?: R2Bucket;
  DYNAMIC_PRIVATE_STATE_BACKUP_EU_R2?: R2Bucket;
}
interface Selection {
  image: string; imageProfileId: string; profile: DynamicProfile; owner: string; fingerprint: string; tier: string;
  tenantId: string; spaceId: string; projectId?: string; projectMain: boolean;
}
interface ProjectMainPreference { profile: string; image_profile_id: string }
interface ProjectMainImageSelection { image: string; imageProfileId: string; profile: DynamicProfile; capabilities: readonly ProjectRuntimeCapability[] }
type ProjectMainReplacementPhase = "stopping" | "stopped" | "starting";
interface ProjectMainReplacement {
  version: 1; phase: ProjectMainReplacementPhase; tenantId: string; spaceId: string; projectId: string;
  fromImage: string; fromProfile: DynamicProfile; toImage: string; toImageProfileId: string;
  toProfile: DynamicProfile; owner: string; updatedAt: number;
}
interface SavedSnapshot {
  id: string;
  fingerprint: string;
  ownerFingerprint?: string;
  imageDigest?: string;
  profile?: DynamicProfile;
  allocationGeneration?: number;
  sizeBytes?: number;
  createdAt: number;
  expiresAt?: number;
}
interface Capacity { holder: string; tenant: string; spaceId: string; projectId: string; actorId: string; expiresAt: number; executionId?: string; fencingToken?: number }
interface PendingSnapshotRetention { snapshot: SavedSnapshot; record: RuntimeSnapshotRetentionRecord }
const SNAPSHOT_RECOVERY_TTL_MS = 29 * 24 * 60 * 60 * 1000;
const PRIVATE_STATE_HARNESS_PORT = 8080;
function snapshotMetadataInvalid(snapshot: SavedSnapshot): boolean {
  return snapshot.sizeBytes !== undefined && (!Number.isSafeInteger(snapshot.sizeBytes) || snapshot.sizeBytes < 0)
    || snapshot.allocationGeneration !== undefined && (!Number.isSafeInteger(snapshot.allocationGeneration) || snapshot.allocationGeneration < 0)
    || snapshot.expiresAt !== undefined && !Number.isFinite(snapshot.expiresAt);
}
async function digest(value: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))].map(v => v.toString(16).padStart(2, "0")).join("");
}

/** The only Tier-6 container class, on Cloudflare's immutable durable_object scheduling policy. All execution,
 * CAS workspace publication, authorization, cancellation and billing stay in SandboxRuntimeBase.
 */
export class DynamicSandboxDO extends SandboxRuntimeBase {
  constructor(ctx: DurableObjectState, env: ConstructorParameters<typeof SandboxRuntimeBase>[1]) {
    super(ctx, env);
    const bindings = env as DynamicBindings;
    applyDurableObjectJurisdiction(env as Record<string, unknown>, bindings.DATA_JURISDICTION, ["CONCURRENCY_DO"]);
  }
  private selected: Selection | undefined;
  private get bindings(): DynamicBindings { return this.env as DynamicBindings; }

  protected override async validateAllocationRequest(scope: ContainerInvocationScope): Promise<void> {
    if (!scope.projectId || scope.installationId) return;
    const selected = await this.resolveProjectMainImage(scope);
    assertProjectRuntimeCapabilities(scope.requiredCapabilities ?? [], selected.capabilities,
      eligibleProjectRuntimeImageProfiles(this.bindings.CONTAINER_IMAGE_REGISTRY, Object.values(this.container?.images ?? {})));
    if (scope.requiredImage && selected.image !== scope.requiredImage) throw new Error("project_runtime_extension_image_unselected");
  }

  protected override async blockErasedProject(scope: { tenantId: string; spaceId: string; projectId?: string }): Promise<void> {
    await super.blockErasedProject(scope);
    await this.flushPendingSnapshotRetention();
    if (scope.projectId) await updateRuntimeSnapshotRetention(this.requireDb(), {
      tenantId: scope.tenantId, spaceId: scope.spaceId, projectId: scope.projectId,
      runtimeObjectSha256: await digest(this.ctx.id.toString()),
    }, "erasure_notified");
    // Local container state is gone. The provider snapshot API has no purge contract, so remove
    // every local restore pointer and report that provider-side expiry/deletion remains separate.
    for (const key of ["dynamic_snapshot", "dynamic_restored", "dynamic_snapshot_restore_candidate", "dynamic_snapshot_restored_id",
      "dynamic_snapshot_restore_error", "dynamic_snapshot_save_error", "dynamic_selection"]) await this.ctx.storage.delete(key);
    await this.ctx.storage.put("dynamic_snapshot_erasure_status", "provider_snapshot_purge_not_supported");
  }

  override async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname === "/_internal/qa/cloudflare-smoke-inspect") {
      const scope = await request.json<{ tenantId: string; spaceId: string; projectId: string; fresh?: boolean }>().catch(() => null);
      if (request.method !== "POST" || !scope || !scope.tenantId
        || !isStagingContainerFixture(this.bindings.ENVIRONMENT ?? "", this.bindings.QA_SEED_ENABLED, scope.spaceId, scope.projectId)
        || !await verifyInternalToken(request.headers.get("x-naelao-internal-token") ?? undefined, scope.tenantId, this.bindings.PLATFORM_SECRET))
        return new Response(null, { status: 404 });
      return this.enqueueSerialized(() => this.inspectStagingSmoke(scope, scope.fresh === true ? "staging-container-smoke-v2" : "staging-container-smoke-v1", scope.fresh === true));
    }
    if (new URL(request.url).pathname === "/_internal/private-state") {
      const body = await request.json<{ tenantId?: string; scope?: unknown; action?: string; requestId?: string;
        expectedManifestVersion?: number; backupId?: string }>().catch(() => ({} as { tenantId?: string; scope?: unknown; action?: string;
          requestId?: string; expectedManifestVersion?: number; backupId?: string }));
      if (!body.tenantId || !this.bindings.PLATFORM_SECRET || !await verifyInternalToken(
        request.headers.get("x-naelao-internal-token") ?? undefined, body.tenantId, this.bindings.PLATFORM_SECRET)) {
        return new Response(null, { status: 403 });
      }
      return this.enqueueSerialized(() => this.privateStateOperation(body));
    }
    if (new URL(request.url).pathname === "/_internal/profile") {
      const scope: { tenantId?: string; reset?: boolean } = await request.json<{ tenantId?: string; reset?: boolean }>().catch(() => ({}));
      if (!scope.tenantId || !this.bindings.PLATFORM_SECRET || !await verifyInternalToken(request.headers.get("x-naelao-internal-token") ?? undefined,
        scope.tenantId, this.bindings.PLATFORM_SECRET)) return new Response(null, { status: 403 });
      if (scope.reset === true) return this.enqueueSerialized(() => this.resetSnapshot());
      let retentionTrackingError: string | undefined;
      if (await this.ctx.storage.get("dynamic_snapshot_registry_pending")) {
        try { await this.flushPendingSnapshotRetention(); }
        catch { retentionTrackingError = "dynamic_snapshot_retention_tracking_unavailable"; }
      }
      let snapshot = await this.ctx.storage.get<SavedSnapshot>("dynamic_snapshot");
      const selection = await this.ctx.storage.get<Selection>("dynamic_selection");
      if (snapshot && selection?.projectMain && !retentionTrackingError) {
        try { await this.trackSnapshotRetention(snapshot, selection); }
        catch { retentionTrackingError = "dynamic_snapshot_retention_tracking_unavailable"; }
      }
      snapshot = await this.ctx.storage.get<SavedSnapshot>("dynamic_snapshot") ?? snapshot;
      const workspaceErasure = await this.ctx.storage.get("workspace_erasure_blocked");
      const restoreError = await this.ctx.storage.get<string>("dynamic_snapshot_restore_error")
        ?? (await this.ctx.storage.get<string>("dynamic_snapshot_restore_candidate") ? "dynamic_snapshot_restore_incomplete" : undefined);
      const saveError = await this.ctx.storage.get<string>("dynamic_snapshot_save_error");
      const snapshotExpiresAt = snapshot ? (snapshot.expiresAt ?? snapshot.createdAt + SNAPSHOT_RECOVERY_TTL_MS) : undefined;
      const localGeneration = await this.ctx.storage.get<number>("workspace_runtime_generation") ?? 0;
      const selectedImageDigest = selection ? await digest(selection.image) : undefined;
      const snapshotStatusError = snapshot
        ? !snapshot.id || !snapshot.fingerprint || !Number.isFinite(snapshot.createdAt) || snapshotMetadataInvalid(snapshot) ? "dynamic_snapshot_record_invalid"
          : selection?.projectMain && snapshot.allocationGeneration !== undefined && snapshot.allocationGeneration > localGeneration ? "dynamic_snapshot_generation_ahead"
          : this.bindings.DYNAMIC_CONTAINER_SNAPSHOTS_ENABLED !== "true" ? "dynamic_snapshot_restore_disabled"
            : selection?.fingerprint !== snapshot.fingerprint ? "dynamic_snapshot_incompatible"
              : snapshot.ownerFingerprint !== undefined && snapshot.ownerFingerprint !== selection?.owner ? "dynamic_snapshot_incompatible"
                : snapshot.imageDigest !== undefined && snapshot.imageDigest !== selectedImageDigest ? "dynamic_snapshot_incompatible"
                  : snapshot.profile !== undefined && JSON.stringify(snapshot.profile) !== JSON.stringify(selection?.profile) ? "dynamic_snapshot_incompatible"
                    : !Number.isFinite(snapshotExpiresAt) ? "dynamic_snapshot_record_invalid"
                      : snapshotExpiresAt! <= Date.now() ? "dynamic_snapshot_expired" : undefined
        : undefined;
      const replacement = await this.ctx.storage.get<ProjectMainReplacement>("project_main_replacement");
      const recoveryError = workspaceErasure ? "workspace_erased" : restoreError ?? snapshotStatusError ?? retentionTrackingError
        ?? (replacement ? "project_main_replacement_reconciliation_required" : undefined);
      const retryableRestoreFailure = restoreError === "dynamic_snapshot_restore_failed"
        || restoreError === "dynamic_snapshot_restore_incomplete";
      const canRestore = Boolean(!replacement && !workspaceErasure && !retentionTrackingError && snapshot && !snapshotStatusError && (!restoreError || retryableRestoreFailure)
        && this.bindings.DYNAMIC_CONTAINER_SNAPSHOTS_ENABLED === "true");
      return Response.json({ enabled: this.bindings.DYNAMIC_CONTAINER_SNAPSHOTS_ENABLED === "true",
        state: recoveryError ? "recovery_required" : snapshot ? "checkpointed" : this.container?.running ? "active" : "empty",
        image: selection?.image, image_profile_id: selection?.imageProfileId ?? "base", checkpoint_created_at: snapshot?.createdAt,
        checkpoint_size_bytes: snapshot?.sizeBytes, checkpoint_generation: snapshot?.allocationGeneration,
        checkpoint_expires_at: snapshotExpiresAt, recovery_error: recoveryError,
        workspace_erasure_blocked: Boolean(workspaceErasure),
        snapshot_save_error: saveError,
        snapshot_retention_tracking_error: retentionTrackingError,
        provider_snapshot_purge: snapshot ? "not_supported" : undefined,
        can_restore: canRestore });
    }
    if (new URL(request.url).pathname === "/_internal/images") {
      if (!this.bindings.PLATFORM_SECRET || !await verifyInternalToken(request.headers.get("x-naelao-internal-token") ?? undefined,
        "naelao-container-catalogue", this.bindings.PLATFORM_SECRET)) return new Response(null, { status: 403 });
      return Response.json({ enabled: true, images: Object.values(this.container?.images ?? {}) });
    }
    const response = await super.fetch(request);
    const restoreCandidate = await this.ctx.storage.get<string>("dynamic_snapshot_restore_candidate");
    if (restoreCandidate && !response.ok && !await this.ctx.storage.get("dynamic_snapshot_restore_error"))
      await this.ctx.storage.put("dynamic_snapshot_restore_error", "dynamic_snapshot_restore_failed");
    return response;
  }

  private privateStateBindings(): PrivateStateBackupBindings {
    const value = this.bindings;
    return { ...(value.DYNAMIC_PRIVATE_STATE_BACKUP_ENABLED ? { enabled: value.DYNAMIC_PRIVATE_STATE_BACKUP_ENABLED } : {}),
      ...(value.DYNAMIC_PRIVATE_STATE_BACKUP_KEY ? { key: value.DYNAMIC_PRIVATE_STATE_BACKUP_KEY } : {}),
      ...(value.DYNAMIC_PRIVATE_STATE_BACKUP_KEY_VERSION ? { keyVersion: value.DYNAMIC_PRIVATE_STATE_BACKUP_KEY_VERSION } : {}),
      ...(value.DYNAMIC_PRIVATE_STATE_BACKUP_JURISDICTION ? { jurisdiction: value.DYNAMIC_PRIVATE_STATE_BACKUP_JURISDICTION } : {}),
      ...(value.DYNAMIC_PRIVATE_STATE_BACKUP_GLOBAL_R2 ? { globalBucket: value.DYNAMIC_PRIVATE_STATE_BACKUP_GLOBAL_R2 } : {}),
      ...(value.DYNAMIC_PRIVATE_STATE_BACKUP_EU_R2 ? { euBucket: value.DYNAMIC_PRIVATE_STATE_BACKUP_EU_R2 } : {}),
      ...(value.DYNAMIC_PRIVATE_STATE_BACKUP_RETENTION_DAYS ? { retentionDays: value.DYNAMIC_PRIVATE_STATE_BACKUP_RETENTION_DAYS } : {}),
      ...(value.DYNAMIC_PRIVATE_STATE_BACKUP_QUOTA_BYTES ? { quotaBytes: value.DYNAMIC_PRIVATE_STATE_BACKUP_QUOTA_BYTES } : {}) };
  }

  private privateStateOperation(body: { tenantId?: string; scope?: unknown; action?: string; requestId?: string;
    expectedManifestVersion?: number; backupId?: string }): Promise<Response> {
    return this.runPrivateStateOperation(body).catch(error => {
      const code = error instanceof Error ? error.message : "project_main_private_state_failed";
      const status = code.includes("disabled") || code.includes("unavailable") || code.includes("unconfigured") ? 503
        : code.includes("erased") ? 410 : code.includes("stale") || code.includes("changed") || code.includes("incompatible") ? 409
          : code.includes("invalid") || code.includes("limit") || code.includes("quota") || code.includes("secret") || code.includes("unsupported") ? 400 : 503;
      return Response.json({ error_code: code }, { status });
    });
  }

  private async runPrivateStateOperation(body: { tenantId?: string; scope?: unknown; action?: string; requestId?: string;
    expectedManifestVersion?: number; backupId?: string }): Promise<Response> {
    if (!body.scope || !validateWorkspaceScope(body.scope) || body.scope.tenantId !== body.tenantId
      || (body.action !== "capture" && body.action !== "restore")) return Response.json({ error_code: "project_main_private_state_request_invalid" }, { status: 400 });
    const scope = body.scope;
    const config = privateStateBackupConfig(this.privateStateBindings(), scope.jurisdiction);
    const selection = await this.ctx.storage.get<Selection>("dynamic_selection");
    if (!selection?.projectMain || selection.tenantId !== scope.tenantId || selection.spaceId !== scope.spaceId
      || selection.projectId !== scope.projectId) return Response.json({ error_code: "project_main_private_state_runtime_scope_mismatch" }, { status: 409 });
    const db = this.bindings.PLATFORM_DB;
    if (!db) return Response.json({ error_code: "project_main_private_state_database_unavailable" }, { status: 503 });
    const savedSelection = await readPrivateStateSelection(db, scope);
    if (savedSelection.version < 1 || !savedSelection.paths.length) return Response.json({ error_code: "project_main_private_state_selection_empty" }, { status: 409 });
    if (body.action === "capture" && (!body.requestId || !Number.isSafeInteger(body.expectedManifestVersion)
      || body.expectedManifestVersion !== savedSelection.version)) return Response.json({ error_code: "project_main_private_state_request_invalid" }, { status: 400 });
    if (body.action === "restore" && (!body.backupId || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(body.backupId)))
      return Response.json({ error_code: "project_main_private_state_request_invalid" }, { status: 400 });
    if (!this.container?.running) return Response.json({ error_code: "project_main_private_state_runtime_not_active" }, { status: 409 });
    const generation = await this.ctx.storage.get<number>("workspace_runtime_generation") ?? 0;
    if (!Number.isSafeInteger(generation) || generation < 1) return Response.json({ error_code: "project_main_private_state_generation_unavailable" }, { status: 409 });
    const imageFingerprint = await digest(selection.image);
    const toolchainFingerprint = await digest(JSON.stringify({ image: selection.image, profile: selection.profile }));
    const port = this.container.getTcpPort(PRIVATE_STATE_HARNESS_PORT);
    const encode = (bytes: Uint8Array) => {
      let value = "";
      for (let offset = 0; offset < bytes.length; offset += 0x8000) value += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
      return btoa(value);
    };
    if (body.action === "capture") {
      const response = await port.fetch(new Request("http://sandbox/private-state/read", { method: "POST",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ paths: savedSelection.paths }) }));
      if (!response.ok) return Response.json({ error_code: "project_main_private_state_capture_failed" }, { status: 503 });
      const result = await response.json<{ files_base64?: Record<string, string> }>();
      const files = Object.entries(result.files_base64 ?? {}).map(([path, encoded]) => ({ path,
        bytes: Uint8Array.from(atob(encoded), character => character.charCodeAt(0)) }));
      const backup = await createPrivateStateBackup(db, this.privateStateBindings(), scope, {
        requestId: body.requestId!, expectedManifestVersion: body.expectedManifestVersion!, allocationGeneration: generation,
        imageFingerprint, toolchainFingerprint, files,
      });
      return Response.json({ backup, selectionVersion: savedSelection.version, encrypted: true,
        providerSnapshotPurge: "not_supported" });
    }
    const restored = await readPrivateStateBackup(db, this.privateStateBindings(), scope, { backupId: body.backupId!,
      allocationGeneration: generation, imageFingerprint, toolchainFingerprint });
    const response = await port.fetch(new Request("http://sandbox/private-state/write", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ files_base64: Object.fromEntries(
        restored.files.map(file => [file.path, encode(file.bytes)])) }) }));
    if (!response.ok) return Response.json({ error_code: "project_main_private_state_restore_failed", backupId: restored.metadata.backupId }, { status: 503 });
    const receipt = await response.json<{ written_paths?: string[]; preserved_paths?: string[] }>();
    return Response.json({ backupId: restored.metadata.backupId, restoredPaths: receipt.written_paths ?? [],
      preservedPaths: receipt.preserved_paths ?? [], imageFingerprint, toolchainFingerprint, encrypted: true,
      providerSnapshotPurge: "not_supported" });
  }

  private async resetSnapshot(): Promise<Response> {
    if (await this.ctx.storage.get<ProjectMainReplacement>("project_main_replacement"))
      return Response.json({ error_code: "project_main_replacement_reconciliation_required" }, { status: 409 });
    try {
      await this.flushPendingSnapshotRetention();
      const selection = await this.ctx.storage.get<Selection>("dynamic_selection");
      if (selection?.projectMain && selection.projectId) await updateRuntimeSnapshotRetention(this.requireDb(), {
        tenantId: selection.tenantId, spaceId: selection.spaceId, projectId: selection.projectId,
        runtimeObjectSha256: await digest(this.ctx.id.toString()),
      }, "reference_dropped");
    } catch {
      return Response.json({ error_code: "dynamic_snapshot_retention_tracking_unavailable" }, { status: 503 });
    }
    await this.stopContainer().catch(() => undefined);
    await this.ctx.storage.delete("dynamic_snapshot");
    await this.ctx.storage.delete("dynamic_restored");
    await this.ctx.storage.delete("dynamic_snapshot_restore_candidate");
    await this.ctx.storage.delete("dynamic_snapshot_restored_id");
    await this.ctx.storage.delete("dynamic_snapshot_restore_error");
    await this.ctx.storage.delete("dynamic_snapshot_save_error");
    await this.ctx.storage.delete("dynamic_selection");
    return Response.json({ reset: true, providerSnapshotPurge: "not_supported" });
  }

  protected override async prepareAllocation(scope: ContainerInvocationScope): Promise<void> {
    const env = this.bindings;
    // The authoritative plan is read at execution time; model/tool arguments cannot raise it.
    if (!env.PLATFORM_DB) throw new Error("container_subscription_service_unavailable");
    // A crash after the D1 retention receipt committed but before the local pointer update leaves
    // this intent pending. Resolve it before considering an empty start or any older snapshot.
    await this.flushPendingSnapshotRetention();
    const isProjectMain = Boolean(scope.projectId && !scope.installationId);
    const tier = await new EntitlementsChecker(env.PLATFORM_DB).getTenantTier(scope.tenantId);
    let image = this.container?.images?.base;
    let imageProfileId = "base";
    let profile: DynamicProfile;
    if (isProjectMain) {
      const selected = await this.resolveProjectMainImage(scope, tier);
      image = selected.image;
      imageProfileId = selected.imageProfileId;
      profile = selected.profile;
      assertProjectRuntimeCapabilities(scope.requiredCapabilities ?? [], selected.capabilities,
        eligibleProjectRuntimeImageProfiles(env.CONTAINER_IMAGE_REGISTRY, Object.values(this.container?.images ?? {})));
      if (scope.requiredImage && selected.image !== scope.requiredImage) throw new Error("project_runtime_extension_image_unselected");
    } else {
      const baseProfile = env.DYNAMIC_CONTAINER_BASE_PROFILE ?? "standard-1";
      if (!isDynamicProfile(baseProfile)) throw new Error("container_base_profile_invalid");
      profile = baseProfile;
    }
    if (scope.installationId) {
      const approved = parseApprovedContainerImages(env.CONTAINER_IMAGE_REGISTRY).find(pin => pin.image === scope.image);
      if (!approved || approved.schedulingPolicy !== "durable_object") throw new Error("container_dynamic_image_not_approved");
      image = approved.image;
      profile = selectDynamicProfile(approved.cpuCores, approved.memoryMb);
      imageProfileId = `installation:${scope.installationId}`;
    } else if (scope.image || scope.dynamicImage) throw new Error("container_installation_required");
    if (!image || !Object.values(this.container?.images ?? {}).includes(image)) throw new Error("container_image_not_in_deployed_image_map");
    assertDynamicPlan(profile, tier);
    // Project-scoped main computers survive run boundaries. Non-project assistant sessions
    // remain run-scoped, while installed sidecars remain bound to their installation identity.
    const owner = await digest(JSON.stringify([scope.tenantId, scope.spaceId, scope.projectId ?? null,
      scope.installationId ?? null, scope.installationScope ?? null,
      scope.installationId || scope.projectId ? null : scope.runId]));
    // Egress-policy changes invalidate snapshots as well as warm processes.
    const fingerprint = await digest(JSON.stringify([image, profile, owner,
      await this.ctx.storage.get("container_egress_profile")]));
    const selected: Selection = { image, imageProfileId, profile, owner, fingerprint, tier,
      tenantId: scope.tenantId, spaceId: scope.spaceId, ...(scope.projectId ? { projectId: scope.projectId } : {}),
      projectMain: Boolean(scope.projectId && !scope.installationId) };
    const current = await this.ctx.storage.get<Selection>("dynamic_selection");
    if (current && current.owner !== owner) throw new Error("container_session_owner_mismatch");
    if (selected.projectMain) await this.prepareProjectMainReplacement(selected, current, scope);
    else if (current && (current.image !== image || current.profile !== profile)) await this.stopContainer();
    this.selected = selected;
    await this.ctx.storage.put("dynamic_selection", selected);
    const existingSnapshot = await this.ctx.storage.get<SavedSnapshot>("dynamic_snapshot");
    if (existingSnapshot && selected.projectMain) await this.trackSnapshotRetention(existingSnapshot, selected);
  }

  private replacementTargets(replacement: ProjectMainReplacement, selection: Selection): boolean {
    return replacement.tenantId === selection.tenantId && replacement.spaceId === selection.spaceId
      && replacement.projectId === selection.projectId && replacement.toImage === selection.image
      && replacement.toImageProfileId === selection.imageProfileId && replacement.toProfile === selection.profile
      && replacement.owner === selection.owner;
  }

  private async prepareProjectMainReplacement(selection: Selection, current: Selection | undefined, scope: ContainerInvocationScope): Promise<void> {
    let replacement = await this.ctx.storage.get<ProjectMainReplacement>("project_main_replacement");
    const changed = Boolean(current && (current.image !== selection.image || current.profile !== selection.profile));
    if (!replacement && changed && current?.projectMain && selection.projectId) {
      replacement = { version: 1, phase: "stopping", tenantId: selection.tenantId, spaceId: selection.spaceId,
        projectId: selection.projectId, fromImage: current.image, fromProfile: current.profile,
        toImage: selection.image, toImageProfileId: selection.imageProfileId, toProfile: selection.profile,
        owner: selection.owner, updatedAt: Date.now() };
      // Persist intent before touching the prior allocation. A retry must reconcile this exact
      // target before any other generation can start.
      await this.ctx.storage.put("project_main_replacement", replacement);
    }
    if (!replacement) return;
    if (replacement.version !== 1 || !["stopping", "stopped", "starting"].includes(replacement.phase)
      || replacement.tenantId !== selection.tenantId
      || replacement.spaceId !== selection.spaceId || replacement.projectId !== selection.projectId)
      throw new Error("project_main_replacement_reconciliation_required");
    await this.markProjectMainReplacementRecoveryRequired(scope);

    if (!this.replacementTargets(replacement, selection)) {
      // Settings may change while a replacement is unresolved. Reconcile the old target first,
      // then retarget only after inspection proves its allocation is gone.
      if (replacement.phase !== "stopped") await this.stopContainer();
      else await this.assertProjectMainProviderStopped();
      replacement = { ...replacement, phase: "stopped", toImage: selection.image,
        toImageProfileId: selection.imageProfileId, toProfile: selection.profile, owner: selection.owner, updatedAt: Date.now() };
      await this.ctx.storage.put("project_main_replacement", replacement);
    }

    if (replacement.phase === "stopping") {
      await this.stopContainer();
      replacement = await this.ctx.storage.get<ProjectMainReplacement>("project_main_replacement") ?? replacement;
    } else if (replacement.phase === "starting") {
      const container = this.container;
      if (container?.running) {
        const info = await container.inspect?.();
        if (!info) throw new Error("project_main_replacement_reconciliation_required");
        if (info.image === selection.image && info.labels?.naelao_owner === selection.owner
          && info.labels?.naelao_image === await digest(selection.image)) return;
        await this.stopContainer();
        replacement = await this.ctx.storage.get<ProjectMainReplacement>("project_main_replacement") ?? replacement;
      } else {
        await this.stopContainer();
        replacement = await this.ctx.storage.get<ProjectMainReplacement>("project_main_replacement") ?? replacement;
      }
    }
    if (replacement.phase === "stopped") {
      await this.assertProjectMainProviderStopped();
      await this.dropProjectMainSnapshotReference(selection);
    }
  }

  private async assertProjectMainProviderStopped(): Promise<void> {
    const container = this.container;
    if (!container || !container.inspect) throw new Error("project_main_replacement_reconciliation_required");
    const info = await container.inspect();
    if (container.running || info !== null) throw new Error("project_main_replacement_reconciliation_required");
  }

  private async markProjectMainReplacementRecoveryRequired(scope: ContainerInvocationScope): Promise<void> {
    const db = this.bindings.PLATFORM_DB;
    if (!db || !scope.projectId) throw new Error("project_main_runtime_registry_unavailable");
    const generation = await this.ctx.storage.get<number>("workspace_runtime_generation") ?? 0;
    const marked = await db.prepare(`UPDATE project_main_runtime_registry /* mark-project-main-replacement-recovery-required */
      SET state='recovery_required',last_seen_at=? WHERE tenant_id=? AND space_id=? AND project_id=?
        AND runtime_object_name=? AND allocation_generation=? AND active_branch=? AND state<>'erased'`)
      .bind(new Date().toISOString(), scope.tenantId, scope.spaceId, scope.projectId,
        `sandbox:${scope.spaceId}:${scope.projectId}`, generation, scope.workspaceBranch ?? "main").run();
    if (!marked.meta.changes) throw new Error("project_main_runtime_registry_write_failed");
  }

  private async dropProjectMainSnapshotReference(selection: Selection): Promise<void> {
    const snapshot = await this.ctx.storage.get<SavedSnapshot>("dynamic_snapshot");
    if (snapshot && selection.projectId) {
      await updateRuntimeSnapshotRetention(this.requireDb(), {
        tenantId: selection.tenantId, spaceId: selection.spaceId, projectId: selection.projectId,
        runtimeObjectSha256: await digest(this.ctx.id.toString()),
      }, "reference_dropped");
      await this.ctx.storage.delete("dynamic_snapshot");
    }
    await this.ctx.storage.delete("dynamic_restored");
    await this.ctx.storage.delete("dynamic_snapshot_restore_candidate");
    await this.ctx.storage.delete("dynamic_snapshot_restored_id");
    await this.ctx.storage.delete("dynamic_snapshot_restore_error");
    await this.ctx.storage.delete("dynamic_snapshot_save_error");
  }

  protected override async stopContainer(preserveSnapshot = false): Promise<void> {
    const replacement = await this.ctx.storage.get<ProjectMainReplacement>("project_main_replacement");
    await super.stopContainer(preserveSnapshot);
    if (!replacement || replacement.phase === "stopped") return;
    await this.assertProjectMainProviderStopped();
    if (replacement.phase === "starting") await this.ctx.storage.delete("project_main_generation_attempt");
    await this.ctx.storage.put("project_main_replacement", { ...replacement, phase: "stopped", updatedAt: Date.now() });
  }

  protected override async afterProjectMainGenerationActivated(scope: ContainerInvocationScope): Promise<void> {
    const replacement = await this.ctx.storage.get<ProjectMainReplacement>("project_main_replacement");
    const selected = await this.ctx.storage.get<Selection>("dynamic_selection");
    if (replacement && selected && selected.projectMain && selected.projectId === scope.projectId
      && this.replacementTargets(replacement, selected) && replacement.phase === "starting")
      await this.ctx.storage.delete("project_main_replacement");
  }

  private async resolveProjectMainImage(scope: ContainerInvocationScope, knownTier?: string): Promise<ProjectMainImageSelection> {
    const env = this.bindings;
    const db = env.PLATFORM_DB;
    if (!db) throw new Error("container_subscription_service_unavailable");
    const tier = knownTier ?? await new EntitlementsChecker(db).getTenantTier(scope.tenantId);
    const preference = await db.prepare(`SELECT profile,image_profile_id FROM project_main_runtime_profiles
      WHERE tenant_id=? AND space_id=? AND project_id=?`)
      .bind(scope.tenantId, scope.spaceId, scope.projectId).first<ProjectMainPreference>();
    const profileValue = preference?.profile ?? env.DYNAMIC_CONTAINER_BASE_PROFILE ?? "standard-1";
    if (!isDynamicProfile(profileValue)) throw new Error("container_base_profile_invalid");
    const imageProfileId = preference?.image_profile_id ?? "base";
    const deployedImages = Object.values(this.container?.images ?? {});
    const eligibleProfiles = eligibleProjectRuntimeImageProfiles(env.CONTAINER_IMAGE_REGISTRY, deployedImages);
    const descriptor = eligibleProfiles.find(candidate => candidate.id === imageProfileId);
    if (!descriptor) throw new Error("project_runtime_image_profile_unavailable");
    if (dynamicProfileOrder(profileValue) < dynamicProfileOrder(descriptor.minimumProfile))
      throw new Error("project_runtime_profile_below_image_minimum");
    try { assertDynamicPlan(profileValue, tier); }
    catch { throw new Error("project_runtime_profile_not_available_for_plan"); }
    let image: string | undefined;
    let capabilities: readonly ProjectRuntimeCapability[] = descriptor.capabilities;
    if (imageProfileId === "base") image = this.container?.images?.base;
    else {
      const pin = parseApprovedContainerImages(env.CONTAINER_IMAGE_REGISTRY).find(candidate => candidate.projectRuntime?.id === imageProfileId
        && candidate.binding === "DYNAMIC_SANDBOX" && candidate.schedulingPolicy === "durable_object"
        && deployedImages.includes(candidate.image));
      if (!pin?.projectRuntime || JSON.stringify(pin.projectRuntime.capabilities) !== JSON.stringify(descriptor.capabilities))
        throw new Error("project_runtime_image_profile_unavailable");
      image = pin.image;
      capabilities = pin.projectRuntime.capabilities;
    }
    if (!image || !deployedImages.includes(image)) throw new Error("project_runtime_image_profile_unavailable");
    return { image, imageProfileId, profile: profileValue, capabilities };
  }

  protected override allocationCreditsPerHour(): number | undefined {
    return this.selected ? dynamicCreditsPerHour(this.selected.profile) : undefined;
  }

  private async capacityRequest(action: "request" | "release" | "cancel", capacity: Capacity, globalLimit?: number, tenantLimit?: number): Promise<number | void> {
    const env = this.bindings;
    if (!env.CONCURRENCY_DO || !env.PLATFORM_SECRET) throw new Error("container_capacity_service_unavailable");
    const stub = env.CONCURRENCY_DO.get(env.CONCURRENCY_DO.idFromName("dynamic-container-capacity"));
    const response = await stub.fetch(new Request("http://concurrency/compute-admission/" + action, { method: "POST", headers: {
      "content-type": "application/json", "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, capacity.tenant),
    }, body: JSON.stringify({ tenant_id: capacity.tenant, holder_id: capacity.holder,
      ...(action === "request" ? { global_limit: globalLimit, tenant_limit: tenantLimit, ttl_ms: Math.max(1000, capacity.expiresAt - Date.now()),
        space_id: capacity.spaceId, project_id: capacity.projectId, actor_id: capacity.actorId, execution_id: capacity.executionId } : {}),
      ...(action === "release" && capacity.fencingToken ? { fencing_token: capacity.fencingToken } : {}) }), signal: AbortSignal.timeout(5000) }));
    if (!response.ok) throw new Error("container_capacity_service_unavailable");
    const body = await readBoundedResponseJson<{ status?: string; fencing_token?: number; released?: boolean; cancelled?: boolean; active?: boolean }>(response, 8192);
    if (action === "request") {
      if (body.status === "cancelled") throw new Error("container_execution_cancelled_by_owner");
      if (body.status === "full") throw new Error("container_admission_queue_full");
      if (body.status !== "admitted" || !Number.isSafeInteger(body.fencing_token)) throw new Error("container_concurrency_limit");
      return body.fencing_token;
    }
    if (action === "release" && !body.released || action === "cancel" && body.active === true) throw new Error("container_capacity_release_failed");
  }

  protected override async reserveCapacity(scope: ContainerInvocationScope, holder: string, expiresAt: number): Promise<void> {
    const limit = Number(this.bindings.DYNAMIC_CONTAINER_MAX_INSTANCES ?? "5");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("container_global_limit_invalid");
    const previous = await this.ctx.storage.get<Capacity>("dynamic_capacity");
    if (previous && previous.holder !== holder) await this.releaseCapacity();
    const capacity = { holder, tenant: scope.tenantId, spaceId: scope.spaceId, projectId: scope.projectId ?? "",
      actorId: scope.actorId, expiresAt: expiresAt + 60000, executionId: scope.executionId };
    // Persist intent first: a lost acquire response is reclaimed by cleanup or the lease TTL.
    await this.ctx.storage.put("dynamic_capacity", capacity);
    try {
      const fencingToken = await this.capacityRequest("request", capacity, limit, dynamicPlanLimits(this.selected?.tier ?? "free").concurrency);
      await this.ctx.storage.put("dynamic_capacity", { ...capacity, fencingToken });
    } catch (error) {
      if (error instanceof Error && ["container_execution_cancelled_by_owner", "container_admission_queue_full"].includes(error.message))
        await this.ctx.storage.delete("dynamic_capacity");
      else await this.releaseCapacity().catch(() => undefined);
      throw error;
    }
  }

  protected override async releaseCapacity(): Promise<void> {
    const capacity = await this.ctx.storage.get<Capacity>("dynamic_capacity");
    if (!capacity) return;
    if (!capacity.fencingToken) return; // Waiting admissions remain queued for same-ID retry or expire.
    await this.capacityRequest("release", capacity);
    await this.ctx.storage.delete("dynamic_capacity");
  }

  protected override async cancelPendingCapacity(scope: ContainerInvocationScope): Promise<void> {
    const capacity = await this.ctx.storage.get<Capacity>("dynamic_capacity");
    if (!capacity || capacity.executionId !== scope.executionId || capacity.tenant !== scope.tenantId) return;
    if (capacity.fencingToken) await this.capacityRequest("release", capacity);
    else await this.capacityRequest("cancel", capacity);
    await this.ctx.storage.delete("dynamic_capacity");
  }

  protected override async startContainer(container: ContainerRuntime, _scope: ContainerInvocationScope | null): Promise<void> {
    const selected = this.selected;
    if (!selected) throw new Error("container_selection_required");
    // Compute after the base class has configured the new egress profile.
    selected.fingerprint = await digest(JSON.stringify([selected.image, selected.profile, selected.owner,
      await this.ctx.storage.get("container_egress_profile")]));
    await this.ctx.storage.put("dynamic_selection", selected);
    const snapshot = await this.ctx.storage.get<SavedSnapshot>("dynamic_snapshot");
    const labels = { naelao_owner: selected.owner, naelao_image: await digest(selected.image) };
    const options = { instance: selected.profile, enableInternet: false, labels };
    await this.ctx.storage.put("dynamic_restored", false);
    if (snapshot) {
      // An incompatible, expired, disabled, or failed restore must be visible to the caller.
      // Starting a clean image here would silently present an empty computer as a restoration.
      await this.ctx.storage.put("dynamic_snapshot_restore_candidate", snapshot.id);
      if (!snapshot.id || !snapshot.fingerprint || !Number.isFinite(snapshot.createdAt) || snapshotMetadataInvalid(snapshot)) {
        await this.ctx.storage.put("dynamic_snapshot_restore_error", "dynamic_snapshot_record_invalid");
        throw new Error("dynamic_snapshot_record_invalid");
      }
      if (this.bindings.DYNAMIC_CONTAINER_SNAPSHOTS_ENABLED !== "true") {
        await this.ctx.storage.put("dynamic_snapshot_restore_error", "dynamic_snapshot_restore_disabled");
        throw new Error("dynamic_snapshot_restore_disabled");
      }
      if (snapshot.fingerprint !== selected.fingerprint) {
        await this.ctx.storage.put("dynamic_snapshot_restore_error", "dynamic_snapshot_incompatible");
        throw new Error("dynamic_snapshot_incompatible");
      }
      if (snapshot.ownerFingerprint !== undefined && snapshot.ownerFingerprint !== selected.owner ||
          snapshot.imageDigest !== undefined && snapshot.imageDigest !== await digest(selected.image) ||
          snapshot.profile !== undefined && JSON.stringify(snapshot.profile) !== JSON.stringify(selected.profile)) {
        await this.ctx.storage.put("dynamic_snapshot_restore_error", "dynamic_snapshot_incompatible");
        throw new Error("dynamic_snapshot_incompatible");
      }
      if (selected.projectMain && snapshot.allocationGeneration !== undefined) {
        const allocationGeneration = await this.ctx.storage.get<number>("workspace_runtime_generation") ?? 0;
        if (snapshot.allocationGeneration >= allocationGeneration) {
          await this.ctx.storage.put("dynamic_snapshot_restore_error", "dynamic_snapshot_generation_not_prior");
          throw new Error("dynamic_snapshot_generation_not_prior");
        }
      }
      const expiresAt = snapshot.expiresAt ?? snapshot.createdAt + SNAPSHOT_RECOVERY_TTL_MS;
      if (!Number.isFinite(expiresAt)) {
        await this.ctx.storage.put("dynamic_snapshot_restore_error", "dynamic_snapshot_record_invalid");
        throw new Error("dynamic_snapshot_record_invalid");
      }
      if (expiresAt <= Date.now()) {
        await this.ctx.storage.put("dynamic_snapshot_restore_error", "dynamic_snapshot_expired");
        throw new Error("dynamic_snapshot_expired");
      }
      await this.ctx.storage.put("dynamic_restored", true);
      try {
        container.start({ ...options, containerSnapshot: { id: snapshot.id } });
      } catch {
        await this.ctx.storage.put("dynamic_snapshot_restore_error", "dynamic_snapshot_restore_failed");
        throw new Error("dynamic_snapshot_restore_failed");
      }
      return;
    }
    await this.ctx.storage.delete("dynamic_snapshot_restore_candidate");
    await this.ctx.storage.delete("dynamic_snapshot_restored_id");
    await this.ctx.storage.delete("dynamic_snapshot_restore_error");
    await this.ctx.storage.put("dynamic_restored", false);
    const replacement = await this.ctx.storage.get<ProjectMainReplacement>("project_main_replacement");
    if (replacement && selected.projectMain && this.replacementTargets(replacement, selected)) {
      if (replacement.phase !== "stopped") throw new Error("project_main_replacement_reconciliation_required");
      await this.ctx.storage.put("project_main_replacement", { ...replacement, phase: "starting", updatedAt: Date.now() });
    }
    container.start({ ...options, image: selected.image });
  }

  protected override async verifyContainer(container: ContainerRuntime, _scope: ContainerInvocationScope | null): Promise<void> {
    const selected = this.selected ?? await this.ctx.storage.get<Selection>("dynamic_selection");
    if (!selected) throw new Error("container_selection_required");
    const info = await container.inspect?.();
    const restored = await this.ctx.storage.get<boolean>("dynamic_restored");
    if (!info || info.labels?.naelao_owner !== selected.owner || info.labels?.naelao_image !== await digest(selected.image)
      || (info.image !== selected.image && !(info.image === "" && restored))) {
      if (restored) await this.ctx.storage.put("dynamic_snapshot_restore_error", "dynamic_snapshot_identity_mismatch");
      throw new Error("container_deployed_image_digest_mismatch");
    }
    if (restored) {
      const snapshotId = await this.ctx.storage.get<string>("dynamic_snapshot_restore_candidate");
      if (!snapshotId) throw new Error("dynamic_snapshot_restore_receipt_missing");
      await this.ctx.storage.put("dynamic_snapshot_restored_id", snapshotId);
      await this.ctx.storage.delete("dynamic_snapshot_restore_candidate");
      await this.ctx.storage.delete("dynamic_snapshot_restore_error");
    }
  }

  protected override async discardCheckpoint(): Promise<void> {
    // A failed command or failed replacement snapshot cannot invalidate the last verified
    // private-filesystem recovery point. The authenticated profile reset is the explicit
    // control that drops its reference; the provider snapshot itself remains subject to TTL.
  }

  protected override async beforeIdleStop(container: ContainerRuntime): Promise<void> {
    if (this.bindings.DYNAMIC_CONTAINER_SNAPSHOTS_ENABLED !== "true" || !container.snapshotContainer) return;
    const selected = await this.ctx.storage.get<Selection>("dynamic_selection");
    if (!selected) return;
    // Snapshot only after successful, quiescent execution; R2 remains authoritative for files.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const snapshot = await Promise.race([container.snapshotContainer(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("snapshot_timeout")), 5000);
      })]);
      if (!snapshot.id || !Number.isSafeInteger(snapshot.size) || snapshot.size < 0) throw new Error("snapshot_receipt_invalid");
      const createdAt = Date.now();
      const generation = await this.ctx.storage.get<number>("workspace_runtime_generation") ?? 0;
      const verified: SavedSnapshot = {
        id: snapshot.id, fingerprint: selected.fingerprint, ownerFingerprint: selected.owner,
        imageDigest: await digest(selected.image), profile: selected.profile, allocationGeneration: generation,
        sizeBytes: snapshot.size, createdAt, expiresAt: createdAt + SNAPSHOT_RECOVERY_TTL_MS,
      };
      if (selected.projectMain && selected.projectId) {
        const record: RuntimeSnapshotRetentionRecord = {
          tenantId: selected.tenantId, spaceId: selected.spaceId, projectId: selected.projectId,
          runtimeObjectSha256: await digest(this.ctx.id.toString()), snapshotHandleSha256: await digest(snapshot.id),
          imageSha256: await digest(selected.image), allocationGeneration: generation, sizeBytes: snapshot.size,
          createdAt, expiresAt: verified.expiresAt!,
        };
        await this.ctx.storage.put("dynamic_snapshot_registry_pending", { snapshot: verified, record } satisfies PendingSnapshotRetention);
        await this.flushPendingSnapshotRetention();
      } else {
        await this.ctx.storage.put("dynamic_snapshot", verified);
      }
      // One durable pointer update keeps the previous verified snapshot usable until this
      // replacement has actually completed and its receipt is persisted.
      await this.ctx.storage.delete("dynamic_snapshot_restore_candidate");
      await this.ctx.storage.delete("dynamic_snapshot_restored_id");
      await this.ctx.storage.delete("dynamic_snapshot_restore_error");
      await this.ctx.storage.delete("dynamic_snapshot_save_error");
    } catch {
      // Keep the last verified recovery point when snapshot creation, timeout, or persistence
      // fails. Container snapshot objects expire at the provider's TTL if their pointer is lost.
      await this.ctx.storage.put("dynamic_snapshot_save_error", "dynamic_snapshot_save_failed");
    }
    finally { if (timer !== undefined) clearTimeout(timer); }
  }

  private requireDb(): D1Database {
    const db = this.bindings.PLATFORM_DB;
    if (!db) throw new Error("runtime_snapshot_retention_database_unavailable");
    return db;
  }

  private async trackSnapshotRetention(snapshot: SavedSnapshot, selection: Selection): Promise<void> {
    if (!selection.projectMain || !selection.projectId) return;
    const expiresAt = snapshot.expiresAt ?? snapshot.createdAt + SNAPSHOT_RECOVERY_TTL_MS;
    if (!snapshot.id || !Number.isFinite(expiresAt) || !Number.isFinite(snapshot.createdAt)
      || !Number.isSafeInteger(snapshot.sizeBytes) || snapshot.sizeBytes! < 0
      || !Number.isSafeInteger(snapshot.allocationGeneration) || snapshot.allocationGeneration! < 0) {
      throw new Error("runtime_snapshot_retention_record_invalid");
    }
    const record: RuntimeSnapshotRetentionRecord = {
      tenantId: selection.tenantId, spaceId: selection.spaceId, projectId: selection.projectId,
      runtimeObjectSha256: await digest(this.ctx.id.toString()), snapshotHandleSha256: await digest(snapshot.id),
      imageSha256: snapshot.imageDigest ?? await digest(selection.image), allocationGeneration: snapshot.allocationGeneration!,
      sizeBytes: snapshot.sizeBytes!, createdAt: snapshot.createdAt, expiresAt,
    };
    await this.ctx.storage.put("dynamic_snapshot_registry_pending", { snapshot, record } satisfies PendingSnapshotRetention);
    await this.flushPendingSnapshotRetention();
  }

  private async flushPendingSnapshotRetention(): Promise<void> {
    const pending = await this.ctx.storage.get<PendingSnapshotRetention>("dynamic_snapshot_registry_pending");
    if (!pending) return;
    await recordRuntimeSnapshotRetention(this.requireDb(), pending.record);
    await this.ctx.storage.put("dynamic_snapshot", pending.snapshot);
    await this.ctx.storage.delete("dynamic_snapshot_registry_pending");
  }
}
function dynamicProfileOrder(profile: DynamicProfile): number { return Object.keys(DYNAMIC_PROFILES).indexOf(profile); }
