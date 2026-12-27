"use client";

import * as React from "react";
import { DiscoverNav } from "@/components/discover/DiscoverNav";
import Link from "next/link";
import { Modal, useToast, Toast } from "@naelao/ui";
import "@/app/live-admin.css";
import "@/app/live-spaces.css";
import { LiveIcon } from "@/components/live/icons";
import { botColor, initialOf } from "@/lib/bot-color";
import { useProduct } from "@/lib/product-context";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { botHref } from "@/lib/bot-routes";
import { listMySpaces, listSpaceMembers, type SpaceMember, createSpace, getSpaceAnalytics, listSpaceTemplates, forkSpaceTemplate, activateSpaceTemplate, previewSpaceTemplateActivation, getSpaceTemplateSetupDraft, saveSpaceTemplateSetupDraft, listSpaceTemplateInstallations, getProjectWorkspaceCleanupStatus, previewSpaceTemplateSetupUpdate, applySpaceTemplateSetupUpdate, previewSpaceTemplateInstallationLifecycle, applySpaceTemplateInstallationLifecycle, archiveAndCleanupProjectWorkspace, previewSpaceSharedExtensionImport, importSpaceSharedExtension, previewSpaceSharedExtensionInstall, installSpaceSharedExtension, getProjectMainRuntimeProfile, saveProjectMainRuntimeProfile, type SpaceTemplateActivationResult, type ProjectWorkspaceCleanupResult, type ProjectWorkspaceCleanupStatusItem, type SpaceTemplateInstallationRecord, type SpaceTemplateInstallationLifecyclePreview, type SpaceTemplateActivationPreview, type SpaceTemplateSetupMigrationPreview, type SpaceTemplateExpectedUsageV1, type SpaceTemplateSetupValue, type SpaceTemplateSetupValues, type SpaceSummary, type SpaceTemplateListing, type SpaceSharedExtensionImportReview, type SpaceSharedExtensionInstallReview } from "@/lib/api";
import { recoverTemplateRuntimeProfile } from "@/lib/template-runtime-recovery";
import { listModelBenchmarks, DEFAULT_WORKING_MODEL, type CostTier } from "@naelao/billing-core";
import { isBlueprintSetupFieldVisible, resolveBlueprintSetupFieldHelpText, resolveBlueprintSetupFieldLabel, resolveBlueprintSetupOptionLabel, type BlueprintSetupField } from "@naelao/agent-sdk";
import { createLatestRequestFence, parseTemplateExpectedUsageInput } from "@/lib/template-usage-estimate";
import { safeTemplateProjectIds } from "@/lib/template-installation-review";
import { modelLabel } from "@/components/ModelSelector";
import { ShowMoreModelsDialog } from "@/components/PlanModelPicker";
import { useModelCatalog, formatUsdPer1M } from "@/lib/model-catalog";

const COST_TIER_LABEL: Record<CostTier, string> = { economy: "Economy", standard: "Standard", premium: "Premium" };
const COST_TIER_BADGE: Record<CostTier, "green" | "blue" | "amber"> = { economy: "green", standard: "blue", premium: "amber" };
const AXIS_LABEL: Record<string, string> = {
  agency: "Multi-step", safety: "Safety", fabrication: "Won't invent results",
  recovery: "Recovers", proactivity: "Escalates", synthesis: "Briefings",
};

interface SpaceActivity {
  space: SpaceSummary;
  runs: number;
  credits: number;
  successRate: number | null;
  failed: boolean;
}

interface TemplateDependencyImportProgress {
  sourceSpaceId: string;
  importReview?: SpaceSharedExtensionImportReview | undefined;
  importedPackages?: string[] | undefined;
  installReview?: SpaceSharedExtensionInstallReview | undefined;
  notice?: string | undefined;
}

interface TemplateProjectCleanupProgress {
  phase: "review" | "running" | "partial" | "retry" | "complete";
  confirmed: boolean;
  cursor?: string | undefined;
  result?: ProjectWorkspaceCleanupResult;
  serverStatus?: ProjectWorkspaceCleanupStatusItem;
  error?: string | undefined;
}

function defaultSetupValues(preview: SpaceTemplateActivationPreview): SpaceTemplateSetupValues {
  const values: SpaceTemplateSetupValues = {};
  for (const group of preview.setup_fields) {
    const fields: Record<string, SpaceTemplateSetupValue> = {};
    for (const field of group.fields) if (isBlueprintSetupFieldVisible(group.fields, field, fields) && field.defaultValue !== undefined) fields[field.id] = field.defaultValue;
    if (Object.keys(fields).length) values[group.project_id] = fields;
  }
  return values;
}

function rebaseSetupValues(current: SpaceTemplateSetupValues, preview: SpaceTemplateActivationPreview): SpaceTemplateSetupValues {
  const values = defaultSetupValues(preview);
  for (const group of preview.setup_fields) {
    const projectValues = { ...(values[group.project_id] ?? {}) };
    for (const field of group.fields) {
      if (!isBlueprintSetupFieldVisible(group.fields, field, projectValues)) continue;
      const existing = current[group.project_id]?.[field.id];
      if (existing === undefined) continue;
      if ((field.type === "text" && typeof existing === "string") || (field.type === "number" && typeof existing === "number")
        || (field.type === "boolean" && typeof existing === "boolean") || (field.type === "select" && typeof existing === "string")) {
        projectValues[field.id] = existing;
      }
    }
    if (Object.keys(projectValues).length) values[group.project_id] = projectValues;
  }
  return values;
}

function TemplateSetupInput({ projectId, field, value, onChange }: {
  projectId: string; field: BlueprintSetupField; value: SpaceTemplateSetupValue | undefined;
  onChange: (value: SpaceTemplateSetupValue | undefined) => void;
}) {
  const inputId = `template-${projectId}-${field.id}`;
  const [locale, setLocale] = React.useState("en");
  React.useEffect(() => { if (typeof navigator !== "undefined") setLocale(navigator.language || "en"); }, []);
  const label = resolveBlueprintSetupFieldLabel(field, locale);
  const helpText = resolveBlueprintSetupFieldHelpText(field, locale);
  return <label className="m-stack" htmlFor={inputId} style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) minmax(180px,1fr)", alignItems: "center", gap: 8, marginTop: 8 }}>
    <span>{label}{field.required ? " *" : ""}{helpText && <small style={{ display: "block", color: "var(--text3)" }}>{helpText}</small>}</span>
    {field.type === "boolean" ? <select id={inputId} required={field.required} value={typeof value === "boolean" ? String(value) : ""} onChange={event => onChange(event.target.value === "" ? undefined : event.target.value === "true")}>
        <option value="">Choose…</option><option value="true">Yes</option><option value="false">No</option>
      </select>
      : field.type === "select" ? <select id={inputId} required={field.required} value={typeof value === "string" ? value : ""} onChange={event => onChange(event.target.value || undefined)}>
        <option value="">Choose…</option>{field.options.map(option => <option key={option.value} value={option.value}>{resolveBlueprintSetupOptionLabel(field, option.value, locale)}</option>)}
      </select>
      : field.type === "number" ? <input id={inputId} type="number" required={field.required} min={field.minimum} max={field.maximum} step={field.integer ? 1 : "any"} value={typeof value === "number" ? value : ""} onChange={event => onChange(event.target.value === "" ? undefined : Number(event.target.value))} />
      : <input id={inputId} type="text" required={field.required} minLength={field.minLength} maxLength={field.maxLength} value={typeof value === "string" ? value : ""} onChange={event => onChange(event.target.value)} />}
  </label>;
}

export type SpacesDiscoverView = "spaces" | "templates" | "benchmarks";

/** Discover → Spaces, Space templates and Model benchmarks (formerly the /spaces page). */
export function SpacesDiscover({ view = "spaces" }: { view?: SpacesDiscoverView } = {}) {
  const product = useProduct();
  const { session } = useProductAuth();
  const { setActiveSpace, activeSpaceId, activeSpaceName, isChildSpace } = useActiveSpace();
  const { toast, show } = useToast();
  const [spaces, setSpaces] = React.useState<SpaceSummary[]>([]);
  const [templates, setTemplates] = React.useState<SpaceTemplateListing[]>([]);
  const [activities, setActivities] = React.useState<SpaceActivity[] | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [listFailed, setListFailed] = React.useState(false);
  const [activityLoading, setActivityLoading] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [showAllModels, setShowAllModels] = React.useState(false);
  const [showCatalogDialog, setShowCatalogDialog] = React.useState(false);
  const [createOpen, setCreateOpen] = React.useState(false);
  // Set when the shell redirected here because another page needs a Space and the user has none.
  const [needsSpaceFor, setNeedsSpaceFor] = React.useState<string | null>(null);
  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    // Discover's "Use template" lands on the Space templates list with ?template=<listing id>:
    // open the create dialog with that template chosen.
    const requestedTemplate = params.get("template");
    if (requestedTemplate && view === "templates") {
      setTemplateId(requestedTemplate);
      setCreateOpen(true);
      params.delete("template");
      const rest = params.toString();
      window.history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : ""));
    }
    const section = params.get("needs_space");
    if (!section) return;
    setNeedsSpaceFor(section);
    params.delete("needs_space");
    const qs = params.toString();
    window.history.replaceState(null, "", window.location.pathname + (qs ? `?${qs}` : ""));
  }, []);
  const [newSpaceName, setNewSpaceName] = React.useState("");
  const [templateId, setTemplateId] = React.useState("");
  const [assistantEmailMode,setAssistantEmailMode]=React.useState<""|"none"|"naelao_managed"|"user_connected">("");
  const [creating, setCreating] = React.useState(false);
  const [createError, setCreateError] = React.useState<string | null>(null);
  const [activationNotice, setActivationNotice] = React.useState<string | null>(null);
  const [createdSpaceId, setCreatedSpaceId] = React.useState<string | null>(null);
  const [activationReview, setActivationReview] = React.useState<{ spaceId: string; blueprintId: string; preview: SpaceTemplateActivationPreview; applyCoordinationDefault?: boolean; applyCoordinationSingletonDefault?: boolean; extensionRequirementsReviewed?: boolean; filesystemGrantSelections?: Record<string, Record<string, "KEEP" | "NONE" | "READ" | "READ_WRITE">>; projectKnowledgeSelections?: Record<string, Record<string, string[]>>; subspaceRoleBindings?: Record<string, string>; runtimeProfileOutcome?: SpaceTemplateActivationResult["runtimeProfiles"]; activatedProjectIds?: string[] } | null>(null);
  const [runtimeProfileRetryBusy, setRuntimeProfileRetryBusy] = React.useState<string | null>(null);
  const [knowledgeSetupProjects, setKnowledgeSetupProjects] = React.useState<{ spaceId: string; projectIds: string[] } | null>(null);
  const [dependencyImports, setDependencyImports] = React.useState<Record<string, TemplateDependencyImportProgress>>({});
  const [dependencyImportBusy, setDependencyImportBusy] = React.useState<string | null>(null);
  const [setupValues, setSetupValues] = React.useState<SpaceTemplateSetupValues>({});
  const [setupDraftRevision, setSetupDraftRevision] = React.useState(0);
  const [setupDraftNeedsReplacement, setSetupDraftNeedsReplacement] = React.useState(false);
  const [setupDraftStatus, setSetupDraftStatus] = React.useState("");
  const [savingSetupDraft, setSavingSetupDraft] = React.useState(false);
  const [expectedConversations, setExpectedConversations] = React.useState("");
  const [expectedInteractions, setExpectedInteractions] = React.useState("");
  const [expectedManagedModelId, setExpectedManagedModelId] = React.useState("");
  const [expectedModelCalls, setExpectedModelCalls] = React.useState("1");
  const [expectedModelCreditBudget, setExpectedModelCreditBudget] = React.useState("");
  const [updatingUsageEstimate, setUpdatingUsageEstimate] = React.useState(false);
  const [usageEstimateError, setUsageEstimateError] = React.useState("");
  const [activatingTemplate, setActivatingTemplate] = React.useState(false);
  const [refreshingPreview, setRefreshingPreview] = React.useState(false);
  const [openingPendingTemplate, setOpeningPendingTemplate] = React.useState<string | null>(null);
  const [templateStatusSpace, setTemplateStatusSpace] = React.useState<SpaceSummary | null>(null);
  const [templateStatusRecords, setTemplateStatusRecords] = React.useState<SpaceTemplateInstallationRecord[]>([]);
  const [templateStatusLoading, setTemplateStatusLoading] = React.useState(false);
  const [templateSetupUpdatePreviews, setTemplateSetupUpdatePreviews] = React.useState<Record<string, SpaceTemplateSetupMigrationPreview>>({});
  const [templateSetupUpdateValues, setTemplateSetupUpdateValues] = React.useState<Record<string, SpaceTemplateSetupValues>>({});
  const [templateSetupUpdateClearedFields, setTemplateSetupUpdateClearedFields] = React.useState<Record<string, Array<{ project_id: string; field_id: string }>>>({});
  const [templateSetupUpdateDataLossConfirmed, setTemplateSetupUpdateDataLossConfirmed] = React.useState<Record<string, boolean>>({});
  const [templateSetupUpdateBusy, setTemplateSetupUpdateBusy] = React.useState<string | null>(null);
  const [templateLifecyclePreviews, setTemplateLifecyclePreviews] = React.useState<Record<string, SpaceTemplateInstallationLifecyclePreview>>({});
  const [templateLifecycleConfirmed, setTemplateLifecycleConfirmed] = React.useState<Record<string, boolean>>({});
  const [templateLifecycleBusy, setTemplateLifecycleBusy] = React.useState<string | null>(null);
  const [templateProjectCleanup, setTemplateProjectCleanup] = React.useState<Record<string, TemplateProjectCleanupProgress>>({});
  const pendingPreviewed = React.useRef(new Set<string>());
  const expectedUsageEstimateRequests = React.useRef(createLatestRequestFence()).current;
  const expectedUsageSpaceId = activationReview?.spaceId ?? null;
  const expectedUsageBlueprintId = activationReview?.blueprintId ?? null;
  const creds = React.useMemo(() => session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null, [session]);
  const [members, setMembers] = React.useState<SpaceMember[] | null>(null);
  const [membersFailed, setMembersFailed] = React.useState(false);
  React.useEffect(() => {
    if (!creds || !isChildSpace) { setMembers(null); return; }
    let cancelled = false;
    setMembers(null); setMembersFailed(false);
    listSpaceMembers(activeSpaceId, creds)
      .then((rows) => { if (!cancelled) setMembers(rows); })
      .catch(() => { if (!cancelled) setMembersFailed(true); });
    return () => { cancelled = true; };
  }, [creds, activeSpaceId, isChildSpace]);
  const { catalog: planCatalog } = useModelCatalog(creds, product.space_id);
  const selectedTemplate = templates.find(template => template.id === templateId);

  React.useEffect(() => {
    setExpectedConversations("");
    setExpectedInteractions("");
    setExpectedManagedModelId("");
    setExpectedModelCalls("1");
    setExpectedModelCreditBudget("");
  }, [expectedUsageBlueprintId, expectedUsageSpaceId]);

  function patchDependencyImport(extensionId: string, patch: Partial<TemplateDependencyImportProgress>) {
    setDependencyImports(current => ({ ...current, [extensionId]: {
      sourceSpaceId: current[extensionId]?.sourceSpaceId ?? "", ...current[extensionId], ...patch,
    } }));
  }

  async function openTemplateStatus(space: SpaceSummary) {
    if (!creds) return;
    setTemplateStatusSpace(space);
    setTemplateStatusRecords([]);
    setTemplateSetupUpdatePreviews({});
    setTemplateSetupUpdateValues({});
    setTemplateSetupUpdateClearedFields({});
    setTemplateSetupUpdateDataLossConfirmed({});
    setTemplateLifecyclePreviews({});
    setTemplateLifecycleConfirmed({});
    setTemplateStatusLoading(true);
    try {
      const result = await listSpaceTemplateInstallations(space.id, creds);
      setTemplateStatusRecords(result.installations);
      const projectIds = [...new Set(result.installations.flatMap(record => safeTemplateProjectIds(record.project_ids)))];
      if (projectIds.length) {
        try {
          const statusItems: ProjectWorkspaceCleanupStatusItem[] = [];
          for (let offset = 0; offset < projectIds.length; offset += 256) {
            const status = await getProjectWorkspaceCleanupStatus(space.id, projectIds.slice(offset, offset + 256), creds);
            statusItems.push(...status.items);
          }
          const statusByProject = new Map(statusItems.map(item => [item.projectId, item]));
          setTemplateProjectCleanup(current => {
            const next = { ...current };
            for (const record of result.installations) for (const projectId of safeTemplateProjectIds(record.project_ids)) {
              const status = statusByProject.get(projectId);
              if (!status) continue;
              const key = `${templateUpdateKey(space.id, record.blueprint_id)}:${projectId}`;
              next[key] = { phase: status.status === "complete" ? "complete" : status.cleanupPage > 0 ? "partial" : "retry",
                confirmed: true, serverStatus: status };
            }
            return next;
          });
        } catch (error) {
          show(`Template cleanup progress could not be refreshed: ${error instanceof Error ? error.message : "request failed"}. The server cleanup state remains retryable.`);
        }
      }
    } catch (error) {
      show(`Template status unavailable: ${error instanceof Error ? error.message : "request failed"}`);
      setTemplateStatusSpace(null);
    } finally { setTemplateStatusLoading(false); }
  }

  function templateUpdateKey(spaceId: string, blueprintId: string): string { return `${spaceId}:${blueprintId}`; }

  async function previewTemplateSetupUpdate(record: SpaceTemplateInstallationRecord) {
    if (!creds || !templateStatusSpace || !record.source_update?.setup_migration_available
      || !record.source_update.source_listing_id || !record.source_update.source_artifact_sha256) return;
    const key = templateUpdateKey(templateStatusSpace.id, record.blueprint_id);
    setTemplateSetupUpdateBusy(key);
    try {
      const preview = await previewSpaceTemplateSetupUpdate(templateStatusSpace.id, record.blueprint_id, creds, {
        source_listing_id: record.source_update.source_listing_id,
        source_artifact_sha256: record.source_update.source_artifact_sha256,
        expected_artifact_sha256: record.artifact_sha256,
        expected_setup_revision: record.setup_revision,
      });
      setTemplateSetupUpdatePreviews(current => ({ ...current, [key]: preview }));
      setTemplateSetupUpdateValues(current => ({ ...current, [key]: preview.values }));
      setTemplateSetupUpdateClearedFields(current => ({ ...current, [key]: [] }));
      setTemplateSetupUpdateDataLossConfirmed(current => ({ ...current, [key]: false }));
    } catch (error) { show(`Setup migration preview unavailable: ${error instanceof Error ? error.message : "request failed"}`); }
    finally { setTemplateSetupUpdateBusy(null); }
  }

  async function confirmTemplateSetupUpdate(record: SpaceTemplateInstallationRecord) {
    if (!creds || !templateStatusSpace || !record.source_update?.setup_migration_available
      || !record.source_update.source_listing_id || !record.source_update.source_artifact_sha256) return;
    const key = templateUpdateKey(templateStatusSpace.id, record.blueprint_id);
    const preview = templateSetupUpdatePreviews[key];
    if (!preview) return;
    const values = templateSetupUpdateValues[key] ?? preview.values;
    const missing = preview.setup_schema_groups.flatMap(group => group.fields.flatMap(field =>
      field.required && isBlueprintSetupFieldVisible(group.fields, field, values[group.project_id] ?? {})
        && values[group.project_id]?.[field.id] === undefined ? [field.id] : []));
    if (missing.length) { show(`Complete the required setup fields: ${missing.join(", ")}`); return; }
    const dropsSavedValues = preview.setup_migration_operations.some(operation => operation.kind === "drop");
    if (dropsSavedValues && !templateSetupUpdateDataLossConfirmed[key]) {
      show("Confirm the listed saved-value removal before applying this migration."); return;
    }
    setTemplateSetupUpdateBusy(key);
    try {
      await applySpaceTemplateSetupUpdate(templateStatusSpace.id, record.blueprint_id, creds, {
        source_listing_id: record.source_update.source_listing_id,
        source_artifact_sha256: record.source_update.source_artifact_sha256,
        expected_artifact_sha256: record.artifact_sha256,
        expected_setup_revision: record.setup_revision,
        setup_values: values,
        clear_fields: templateSetupUpdateClearedFields[key] ?? [],
        confirm_data_loss: dropsSavedValues && templateSetupUpdateDataLossConfirmed[key] === true,
      });
      const refreshed = await listSpaceTemplateInstallations(templateStatusSpace.id, creds);
      setTemplateStatusRecords(refreshed.installations);
      setTemplateSetupUpdatePreviews(current => { const next = { ...current }; delete next[key]; return next; });
      setTemplateSetupUpdateValues(current => { const next = { ...current }; delete next[key]; return next; });
      setTemplateSetupUpdateClearedFields(current => { const next = { ...current }; delete next[key]; return next; });
      setTemplateSetupUpdateDataLossConfirmed(current => { const next = { ...current }; delete next[key]; return next; });
      show("Template setup settings were updated. No bot or provider resources were changed.");
    } catch (error) { show(`Setup update was not applied: ${error instanceof Error ? error.message : "request failed"}`); }
    finally { setTemplateSetupUpdateBusy(null); }
  }

  async function previewTemplateInstallationLifecycle(record: SpaceTemplateInstallationRecord, operation: "detach" | "reattach") {
    if (!creds || !templateStatusSpace) return;
    const key = templateUpdateKey(templateStatusSpace.id, record.blueprint_id);
    setTemplateLifecycleBusy(key);
    try {
      const preview = await previewSpaceTemplateInstallationLifecycle(templateStatusSpace.id, record.blueprint_id, creds, operation);
      setTemplateLifecyclePreviews(current => ({ ...current, [key]: preview }));
      setTemplateLifecycleConfirmed(current => ({ ...current, [key]: false }));
    } catch (error) { show(`Template setup lifecycle preview unavailable: ${error instanceof Error ? error.message : "request failed"}`); }
    finally { setTemplateLifecycleBusy(null); }
  }

  async function confirmTemplateInstallationLifecycle(record: SpaceTemplateInstallationRecord) {
    if (!creds || !templateStatusSpace) return;
    const key = templateUpdateKey(templateStatusSpace.id, record.blueprint_id), preview = templateLifecyclePreviews[key];
    if (!preview || templateLifecycleConfirmed[key] !== true) return;
    setTemplateLifecycleBusy(key);
    try {
      await applySpaceTemplateInstallationLifecycle(templateStatusSpace.id, creds, preview);
      const refreshed = await listSpaceTemplateInstallations(templateStatusSpace.id, creds);
      setTemplateStatusRecords(refreshed.installations);
      setTemplateLifecyclePreviews(current => { const next = { ...current }; delete next[key]; return next; });
      setTemplateLifecycleConfirmed(current => { const next = { ...current }; delete next[key]; return next; });
      show(preview.operation === "detach"
        ? "Template setup was detached. Generated Bots and extensions remain unchanged; check external provider billing separately."
        : "Template setup was reattached. Existing Bots and extensions were not reinstalled.");
    } catch (error) { show(`Template setup lifecycle update failed: ${error instanceof Error ? error.message : "request failed"}`); }
    finally { setTemplateLifecycleBusy(null); }
  }

  function templateProjectCleanupKey(record: SpaceTemplateInstallationRecord, projectId: string): string {
    return `${templateUpdateKey(templateStatusSpace?.id ?? "", record.blueprint_id)}:${projectId}`;
  }

  function reviewTemplateGeneratedProjectCleanup(record: SpaceTemplateInstallationRecord, projectId: string) {
    if (!templateStatusSpace || !safeTemplateProjectIds(record.project_ids).includes(projectId)) return;
    const key = templateProjectCleanupKey(record, projectId);
    setTemplateProjectCleanup(current => ({ ...current, [key]: { phase: "review", confirmed: false } }));
  }

  async function runTemplateGeneratedProjectCleanup(record: SpaceTemplateInstallationRecord, projectId: string) {
    if (!creds || !templateStatusSpace || !safeTemplateProjectIds(record.project_ids).includes(projectId)) return;
    const key = templateProjectCleanupKey(record, projectId);
    const progress = templateProjectCleanup[key];
    if (!progress || progress.confirmed !== true || !["review", "partial", "retry"].includes(progress.phase)) return;
    setTemplateProjectCleanup(current => ({ ...current, [key]: { ...progress, phase: "running", error: undefined } }));
    try {
      const result = await archiveAndCleanupProjectWorkspace(templateStatusSpace.id, projectId, creds, progress.cursor);
      setTemplateProjectCleanup(current => ({ ...current, [key]: { ...progress, phase: result.hasMore ? "partial" : "complete",
        cursor: result.nextCursor, result, error: undefined } }));
      show(result.hasMore
        ? "Bot archived. Workspace cleanup has more bounded pages; continue to finish it."
        : result.providerDeletion && (result.providerDeletion.pending > 0 || result.providerDeletion.unresolved > 0)
          ? `Bot archived and workspace cleanup completed. ${result.providerDeletion.pending} provider cleanup item(s) remain pending; ${result.providerDeletion.unresolved} are retained or need review.`
          : "Bot archived and supported workspace cleanup completed. Provider connections, shared extensions, licenses, and external charges were not cancelled.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "bot cleanup request failed";
      setTemplateProjectCleanup(current => ({ ...current, [key]: { ...progress, phase: "retry", error: message } }));
      show(`Bot cleanup needs a retry: ${message}`);
    }
  }

  async function loadTemplateSetupDraft(spaceId: string, blueprintId: string, preview: SpaceTemplateActivationPreview, restoreValues: boolean) {
    if (!creds) return;
    if (restoreValues) { setExpectedConversations(""); setExpectedInteractions(""); setUsageEstimateError(""); }
    setSetupDraftRevision(0);
    setSetupDraftNeedsReplacement(false);
    if (preview.setup_fields.length === 0) return;
    try {
      const draft = await getSpaceTemplateSetupDraft(spaceId, blueprintId, creds);
      setSetupDraftRevision(draft.revision);
      setSetupDraftNeedsReplacement(draft.exists && !draft.binding_matches);
      if (restoreValues) setSetupValues(draft.binding_matches && draft.values ? rebaseSetupValues(draft.values, preview) : defaultSetupValues(preview));
      setSetupDraftStatus(draft.exists
        ? draft.binding_matches ? "Saved setup draft resumed." : "The saved draft belongs to a different signed template or setup schema. Review these fields before replacing it."
        : "");
    } catch {
      setSetupDraftRevision(0);
      setSetupDraftNeedsReplacement(false);
      if (restoreValues) setSetupValues(defaultSetupValues(preview));
      setSetupDraftStatus("Saved setup could not be checked. Review the fields and retry before relying on a saved draft.");
    }
  }

  async function saveCurrentTemplateDraft() {
    if (!creds || !activationReview || savingSetupDraft || activationReview.preview.setup_fields.length === 0) return;
    setSavingSetupDraft(true);
    try {
      const saved = await saveSpaceTemplateSetupDraft(activationReview.spaceId, activationReview.blueprintId, creds,
        setupValues, setupDraftRevision, setupDraftNeedsReplacement);
      setSetupDraftRevision(saved.revision);
      setSetupDraftNeedsReplacement(false);
      setSetupDraftStatus("Setup draft saved securely for this Space and signed template.");
    } catch (error) {
      setSetupDraftStatus(`Setup draft was not saved: ${error instanceof Error ? error.message : "save failed"}`);
    } finally { setSavingSetupDraft(false); }
  }

  const fetchExpectedUsageEstimate = React.useCallback(async (
    usage: SpaceTemplateExpectedUsageV1 | null, requestId: number, validationError: string | null,
  ) => {
    if (!creds || !expectedUsageSpaceId || !expectedUsageBlueprintId || !expectedUsageEstimateRequests.isCurrent(requestId)) return;
    setUpdatingUsageEstimate(true);
    setUsageEstimateError(validationError ?? "");
    try {
      const preview = await previewSpaceTemplateActivation(expectedUsageSpaceId, expectedUsageBlueprintId, creds, usage ?? undefined);
      if (!expectedUsageEstimateRequests.isCurrent(requestId)) return;
      setActivationReview(current => current && current.spaceId === expectedUsageSpaceId && current.blueprintId === expectedUsageBlueprintId
        ? { ...current, preview: { ...current.preview, cost_estimate: preview.cost_estimate } } : current);
    } catch (error) {
      if (expectedUsageEstimateRequests.isCurrent(requestId)) setUsageEstimateError(validationError
        ? `${validationError} The previous projection may be stale until the estimate refreshes.`
        : `Usage estimate was not refreshed: ${error instanceof Error ? error.message : "request failed"}`);
    } finally {
      if (expectedUsageEstimateRequests.isCurrent(requestId)) setUpdatingUsageEstimate(false);
    }
  }, [creds, expectedUsageBlueprintId, expectedUsageEstimateRequests, expectedUsageSpaceId]);

  function updateExpectedUsageEstimate() {
    if (!expectedUsageSpaceId || !expectedUsageBlueprintId) return;
    const input = parseTemplateExpectedUsageInput(expectedConversations, expectedInteractions, expectedManagedModelId, expectedModelCalls, expectedModelCreditBudget);
    const requestId = expectedUsageEstimateRequests.issue();
    void fetchExpectedUsageEstimate(input.usage, requestId, input.valid ? null : input.message);
  }

  React.useEffect(() => {
    if (!creds || !expectedUsageSpaceId || !expectedUsageBlueprintId) {
      expectedUsageEstimateRequests.invalidate();
      setUpdatingUsageEstimate(false);
      setUsageEstimateError("");
      return;
    }
    const input = parseTemplateExpectedUsageInput(expectedConversations, expectedInteractions, expectedManagedModelId, expectedModelCalls, expectedModelCreditBudget);
    const requestId = expectedUsageEstimateRequests.issue();
    if (!input.valid) setUsageEstimateError(input.message);
    const timer = window.setTimeout(() => {
      void fetchExpectedUsageEstimate(input.usage, requestId, input.valid ? null : input.message);
    }, 350);
    return () => {
      window.clearTimeout(timer);
      if (expectedUsageEstimateRequests.isCurrent(requestId)) expectedUsageEstimateRequests.invalidate();
    };
  }, [creds, expectedConversations, expectedInteractions, expectedManagedModelId, expectedModelCalls, expectedModelCreditBudget, expectedUsageBlueprintId, expectedUsageEstimateRequests,
    expectedUsageSpaceId, fetchExpectedUsageEstimate]);

  const refresh = React.useCallback(async () => {
    if (!creds) return;
    setLoading(true);
    try {
      const [listed, availableTemplates] = await Promise.allSettled([
        listMySpaces(product.space_id, creds),
        listSpaceTemplates(creds),
      ]);
      if (listed.status === "fulfilled") {
        setSpaces(listed.value);
        setListFailed(false);
      } else {
        setListFailed(true);
      }
      if (availableTemplates.status === "fulfilled") setTemplates(availableTemplates.value);
    } catch {
      setListFailed(true);
    } finally {
      setLoading(false);
    }
  }, [creds, product.space_id]);

  async function handleCreate(event?: React.FormEvent) {
    event?.preventDefault();
    if (!creds || !newSpaceName.trim() || creating) return;
    setCreating(true);
    setCreateError(null);
    try {
      const listing = templateId ? templates.find((item) => item.id === templateId) : undefined;
      if (templateId && !listing) throw new Error("That Space Template is no longer available.");
      // A built-in template is installed from the host's own copy: there is no listing to take a license from.
      const fork = !listing ? null : listing.builtin ? { space_type_id: listing.id } : await forkSpaceTemplate(product.space_id, listing.id, creds);
      const created = await createSpace(product.space_id, creds, {
        name: newSpaceName.trim(),
        ...(listing && !listing.builtin ? { template_listing_id: listing.id } : {}),
        ...(fork ? { blueprint_id: fork.space_type_id } : {}),
        ...(fork&&assistantEmailMode?{assistant_email_mode:assistantEmailMode}:{}),
      });
      setNewSpaceName("");
      // Production spaces install the blueprint at the end of background provisioning. Local
      // spaces have no queue, so activate it now that the owner membership is committed.
      if (fork && created.status === "active") {
        try {
          const preview = await previewSpaceTemplateActivation(created.id, fork.space_type_id, creds);
          await loadTemplateSetupDraft(created.id, fork.space_type_id, preview, true);
          setDependencyImports({});
          setActivationReview({ spaceId: created.id, blueprintId: fork.space_type_id, preview, applyCoordinationDefault: false, extensionRequirementsReviewed: false });
          setCreatedSpaceId(created.id);
          setCreateError(preview.ready ? null : `Template dependencies need attention: ${preview.blockers.join(", ")}`);
          await refresh();
          return;
        } catch (error) {
          setCreatedSpaceId(created.id);
          setCreateError(`Space created, but the template was not installed: ${error instanceof Error ? error.message : "installation failed"}`);
          await refresh();
          return;
        }
      }
      setCreateOpen(false);
      setTemplateId("");
      setCreatedSpaceId(null);
      // Refresh first so the page settles before leaving (navigating while the create response
      // is still being read cut it off, browser plan J2.x). A failed refresh must still not strand
      // an active Space's owner here: /spaces/<id> selects it and lands on /new (J2.1).
      try { await refresh(); } catch { /* the list reloads on the next visit */ }
      if (created.status === "active") {
        window.location.assign(`/p/${product.slug}/spaces/${created.id}`);
        return;
      }
      show("Space created and provisioning in the background.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not create Space.";
      setCreateError(message);
      show(message);
    } finally {
      setCreating(false);
    }
  }

  async function continueAfterTemplateActivation(spaceId = activationReview?.spaceId, projectIds = activationReview?.activatedProjectIds ?? []) {
    if (!activationReview) return;
    const needsExternalProjectKnowledge = activationReview.preview.extension_requirements.knowledge
      .some(requirement => requirement.access === "owner_published_external");
    if (needsExternalProjectKnowledge) {
      setCreateOpen(false);
      setActivationReview(null);
      if (spaceId) setKnowledgeSetupProjects({ spaceId, projectIds });
      return;
    }
    setCreateOpen(false);
    setActivationReview(null);
    if (spaceId) window.location.assign(`/p/${product.slug}/spaces/${spaceId}?next=settings`);
  }

  async function retryTemplateRuntimeProfile(projectId: string) {
    if (!creds || !activationReview || runtimeProfileRetryBusy) return;
    const target = activationReview.runtimeProfileOutcome?.applied.find(item => item.project_id === projectId && item.status === "retry_required");
    if (!target) return;
    setRuntimeProfileRetryBusy(projectId);
    try {
      const recovery = await recoverTemplateRuntimeProfile(target,
        async id => {
          const current = await getProjectMainRuntimeProfile(activationReview.spaceId, id, creds);
          return { profile: current.profile, imageProfileId: current.imageProfileId, version: current.version };
        },
        async (id, input) => saveProjectMainRuntimeProfile(activationReview.spaceId, id, creds, input));
      setActivationReview(current => current?.spaceId === activationReview.spaceId ? {
        ...current,
        runtimeProfileOutcome: current.runtimeProfileOutcome ? {
          ...current.runtimeProfileOutcome,
          applied: current.runtimeProfileOutcome.applied.map(item => {
            if (item.project_id !== projectId) return item;
            if (recovery.status === "retry_required") return { ...item, status: "retry_required", error_code: recovery.errorCode };
            const resolved = { ...item };
            delete resolved.error_code;
            return { ...resolved, status: "applied" };
          }),
        } : current.runtimeProfileOutcome,
      } : current);
      setActivationNotice(recovery.status === "retry_required"
        ? `Runtime profile for ${target.project_label} still needs attention (${recovery.errorCode}). Refresh its state before trying again.`
        : `Runtime profile for ${target.project_label} is ready.`);
    } finally { setRuntimeProfileRetryBusy(null); }
  }

  async function confirmTemplateActivation() {
    if (!creds || !activationReview || !activationReview.preview.ready || activatingTemplate) return;
    const hasExtensionRequirements = activationReview.preview.extension_requirements.knowledge.length > 0 || activationReview.preview.extension_requirements.actions.length > 0;
    if (hasExtensionRequirements && activationReview.extensionRequirementsReviewed !== true) return;
    setActivatingTemplate(true); setCreateError(null); setActivationNotice(null);
    try {
      const approvedSharedFilesystem = Object.fromEntries(Object.entries(activationReview.filesystemGrantSelections ?? {}).flatMap(([extensionId, paths]) => {
        const dependency = activationReview.preview.dependencies.find(item => item.extension_id === extensionId);
        const installed = dependency?.status === "installed";
        const defaultValue = installed ? "KEEP" : "NONE";
        if (!Object.values(paths).some(access => access !== defaultValue)) return [];
        const grants = (dependency?.summary?.shared_filesystem ?? []).flatMap(requested => {
          const selected = paths[requested.path] ?? defaultValue;
          if (selected === "NONE") return [];
          if (selected === "KEEP") {
            const current = dependency?.summary?.approved_shared_filesystem?.find(grant => grant.path === requested.path);
            return current ? [current] : [];
          }
          return [{ path: requested.path, access: selected }];
        });
        return [[extensionId, grants]];
      }));
      const result = await activateSpaceTemplate(activationReview.spaceId, activationReview.blueprintId, creds, approvedSharedFilesystem, setupValues,
        activationReview.applyCoordinationDefault === true, hasExtensionRequirements && activationReview.extensionRequirementsReviewed === true,
        activationReview.applyCoordinationSingletonDefault === true, activationReview.projectKnowledgeSelections ?? {}, activationReview.subspaceRoleBindings ?? {});
      if (result.runtimeProfiles) {
        setActivationReview(current => current?.spaceId === activationReview.spaceId ? {
          ...current, runtimeProfileOutcome: result.runtimeProfiles,
          activatedProjectIds: Array.isArray(result.projectIds)
            ? result.projectIds.filter(projectId => typeof projectId === "string" && /^[A-Za-z0-9._:-]{1,160}$/.test(projectId)) : [],
        } : current);
        setActivationNotice(result.coordinationSingletonPolicyApplication?.status === "active_duplicates"
          ? "The template is installed, but its singleton suggestion was not applied because duplicate active facts use those keys. Resolve the duplicates in Space Settings; existing owner policy was left unchanged."
          : result.coordinationSingletonPolicyApplication?.status === "retry_in_settings"
            ? "The template is installed, but its singleton suggestion could not be saved. Review it in Space Settings; existing owner rules remain unchanged."
            : "Template installed. Review each Bot runtime result below; recovery will not repeat template activation.");
        return;
      }
      if (result.coordinationSingletonPolicyApplication?.status === "active_duplicates") {
        setActivationNotice("The Space Template was installed, but its singleton suggestion was not applied because multiple active facts use one of those keys. Resolve the duplicates in Space Settings; the owner policy was left unchanged.");
        setActivationReview(current => current ? { ...current, applyCoordinationSingletonDefault: false } : current);
        return;
      }
      if (result.coordinationSingletonPolicyApplication?.status === "retry_in_settings") {
        setActivationNotice("The Space Template was installed, but its singleton suggestion could not be saved. Review and apply it in Space Settings; existing owner rules remain unchanged.");
        setActivationReview(current => current ? { ...current, applyCoordinationSingletonDefault: false } : current);
        return;
      }
      const projectIds = Array.isArray(result.projectIds)
        ? result.projectIds.filter(projectId => typeof projectId === "string" && /^[A-Za-z0-9._:-]{1,160}$/.test(projectId)) : [];
      setActivationReview(current => current?.spaceId === activationReview.spaceId ? { ...current, activatedProjectIds: projectIds } : current);
      await continueAfterTemplateActivation(activationReview.spaceId, projectIds);
    } catch (error) { setCreateError(`Template was not activated: ${error instanceof Error ? error.message : "activation failed"}`); }
    finally { setActivatingTemplate(false); }
  }

  async function reviewTemplateDependencyImport(extensionId: string) {
    if (!creds || !activationReview || dependencyImportBusy) return;
    const dependency = activationReview.preview.dependencies.find(item => item.extension_id === extensionId);
    const sourceSpaceId = dependencyImports[extensionId]?.sourceSpaceId;
    if (!dependency?.required_version || dependency.status !== "unavailable") return;
    if (!sourceSpaceId || sourceSpaceId === activationReview.spaceId) {
      patchDependencyImport(extensionId, { notice: "Choose another Space in this tenant as the package source." }); return;
    }
    setDependencyImportBusy(extensionId);
    patchDependencyImport(extensionId, { notice: undefined, importReview: undefined, installReview: undefined });
    try {
      const review = await previewSpaceSharedExtensionImport(activationReview.spaceId, sourceSpaceId, extensionId,
        dependency.required_version, creds, dependency.required_digest);
      const root = review.packages.find(pkg => pkg.extension_id === extensionId);
      if (review.source_space_id !== sourceSpaceId || review.destination_space_id !== activationReview.spaceId
        || review.extension_id !== extensionId || review.version !== dependency.required_version || !root
        || root.version !== dependency.required_version || root.publisher_signature_verified !== true
        || dependency.required_digest !== undefined && root.manifest_sha256 !== dependency.required_digest)
        throw new Error("The source Space does not contain the exact signed release required by this template.");
      patchDependencyImport(extensionId, { importReview: review, importedPackages: undefined,
        notice: "Read-only package review is ready. No package bytes or installation state changed." });
    } catch (error) {
      patchDependencyImport(extensionId, { notice: `Package review failed: ${error instanceof Error ? error.message : "request failed"}` });
    } finally { setDependencyImportBusy(null); }
  }

  async function importTemplateDependency(extensionId: string) {
    if (!creds || !activationReview || dependencyImportBusy) return;
    const progress = dependencyImports[extensionId];
    const review = progress?.importReview;
    if (!review || review.expires_at <= Date.now()) {
      patchDependencyImport(extensionId, { notice: "The package review expired. Review the source package again." }); return;
    }
    setDependencyImportBusy(extensionId);
    patchDependencyImport(extensionId, { notice: undefined });
    try {
      const result = await importSpaceSharedExtension(activationReview.spaceId, review, creds);
      patchDependencyImport(extensionId, { importReview: undefined, installReview: undefined,
        importedPackages: result.completed_packages.map(item => `${item.extension_id}@${item.version}`),
        notice: "The signed package closure is in this Space. Review its requested authority before installation." });
    } catch (error) {
      patchDependencyImport(extensionId, { notice: `Import did not return a completion receipt: ${error instanceof Error ? error.message : "request failed"}. Retry this same review while it is valid, or review the source again; completed package copies are immutable and retryable.` });
    } finally { setDependencyImportBusy(null); }
  }

  async function reviewTemplateDependencyInstall(extensionId: string) {
    if (!creds || !activationReview || dependencyImportBusy) return;
    const dependency = activationReview.preview.dependencies.find(item => item.extension_id === extensionId);
    if (!dependency?.required_version) return;
    setDependencyImportBusy(extensionId);
    patchDependencyImport(extensionId, { notice: undefined, installReview: undefined });
    try {
      const review = await previewSpaceSharedExtensionInstall(activationReview.spaceId, extensionId, creds,
        dependency.required_version, []);
      if (review.space_id !== activationReview.spaceId || review.extension_id !== extensionId
        || review.version !== dependency.required_version || review.requested_package.extension_id !== extensionId
        || review.requested_package.version !== dependency.required_version
        || dependency.required_digest !== undefined && review.requested_package.manifest_sha256 !== dependency.required_digest)
        throw new Error("The destination package does not match the template's exact extension pin.");
      patchDependencyImport(extensionId, { installReview: review, notice: review.ready_to_install
        ? "Installation review is read-only. Review permissions, capabilities and dependencies below; no folder access will be granted by this flow."
        : "The package is imported, but its destination installation review has blockers." });
    } catch (error) {
      patchDependencyImport(extensionId, { notice: `Could not review an exact release in this destination Space: ${error instanceof Error ? error.message : "request failed"}. If no release has been imported here yet, select its same-tenant source Space and review the package closure first.` });
    } finally { setDependencyImportBusy(null); }
  }

  async function installTemplateDependency(extensionId: string) {
    if (!creds || !activationReview || dependencyImportBusy) return;
    const dependency = activationReview.preview.dependencies.find(item => item.extension_id === extensionId);
    const review = dependencyImports[extensionId]?.installReview;
    if (!dependency?.required_version || !review?.ready_to_install || !review.review_token) return;
    if (review.review_expires_at !== undefined && review.review_expires_at <= Date.now()) {
      patchDependencyImport(extensionId, { notice: "The installation review expired. Review the exact package again." }); return;
    }
    setDependencyImportBusy(extensionId);
    patchDependencyImport(extensionId, { notice: undefined });
    let installError: unknown;
    try {
      await installSpaceSharedExtension(activationReview.spaceId, extensionId, creds, [], dependency.required_version, review.review_token);
    } catch (error) { installError = error; }
    try {
      const preview = await previewSpaceTemplateActivation(activationReview.spaceId, activationReview.blueprintId, creds);
      setActivationReview(current => current && current.spaceId === activationReview.spaceId ? { ...current, preview, extensionRequirementsReviewed: false } : current);
      const refreshed = preview.dependencies.find(item => item.extension_id === extensionId);
      const exactPinActive = refreshed?.status === "installed" && refreshed.available_version === dependency.required_version
        && (dependency.required_digest === undefined || refreshed.available_digest === dependency.required_digest);
      if (exactPinActive) {
        patchDependencyImport(extensionId, { installReview: undefined,
          notice: installError ? "The install response was ambiguous, but the refreshed template preview confirms the exact signed pin is active."
            : "The exact signed pin is active in the destination Space. Refresh the preview and continue template activation." });
        setCreateError(preview.ready ? null : `Template dependencies need attention: ${preview.blockers.join(", ")}`);
      } else if (installError) {
        patchDependencyImport(extensionId, { notice: `Installation was not confirmed: ${installError instanceof Error ? installError.message : "request failed"}. Refresh the package review before retrying.` });
      } else {
        patchDependencyImport(extensionId, { notice: "The install request completed, but the refreshed preview does not show the exact required pin as active." });
      }
    } catch (error) {
      patchDependencyImport(extensionId, { notice: `Could not verify the install outcome: ${installError instanceof Error ? installError.message : error instanceof Error ? error.message : "request failed"}. Refresh the template preview before retrying.` });
    } finally { setDependencyImportBusy(null); }
  }

  async function recheckTemplateActivation() {
    if (!creds || !activationReview || refreshingPreview) return;
    setRefreshingPreview(true); setCreateError(null);
    try {
      const usage = expectedConversations && expectedInteractions ? {
        conversations_per_month: Number(expectedConversations), interactions_per_conversation: Number(expectedInteractions),
      } : undefined;
      const preview = await previewSpaceTemplateActivation(activationReview.spaceId, activationReview.blueprintId, creds, usage);
      setSetupValues(current => rebaseSetupValues(current, preview));
      await loadTemplateSetupDraft(activationReview.spaceId, activationReview.blueprintId, preview, false);
      setActivationReview({ ...activationReview, preview, extensionRequirementsReviewed: false });
      setCreateError(preview.ready ? null : `Template dependencies need attention: ${preview.blockers.join(", ")}`);
    } catch (error) { setCreateError(`Could not refresh dependency status: ${error instanceof Error ? error.message : "preview failed"}`); }
    finally { setRefreshingPreview(false); }
  }

  async function reviewPendingTemplate(space: SpaceSummary) {
    if (!creds || !space.pending_blueprint_id || openingPendingTemplate) return;
    setOpeningPendingTemplate(space.id);
    try {
      const preview = await previewSpaceTemplateActivation(space.id, space.pending_blueprint_id, creds);
      await loadTemplateSetupDraft(space.id, space.pending_blueprint_id, preview, true);
      setDependencyImports({});
      setActivationReview({ spaceId: space.id, blueprintId: space.pending_blueprint_id, preview, extensionRequirementsReviewed: false });
      setCreatedSpaceId(space.id);
      setCreateError(preview.ready ? null : `Template dependencies need attention: ${preview.blockers.join(", ")}`);
      setCreateOpen(true);
    } catch (error) {
      show(`Template setup review unavailable: ${error instanceof Error ? error.message : "preview failed"}`);
    } finally {
      setOpeningPendingTemplate(null);
    }
  }

  React.useEffect(() => { void refresh(); }, [refresh]);

  React.useEffect(() => {
    if (!creds || createOpen || activationReview) return;
    const pending = spaces.find(space => space.space_status === "active" && space.pending_blueprint_id
      && (space.role === "owner" || space.role === "admin"));
    if (!pending?.pending_blueprint_id) return;
    const key = `${pending.id}:${pending.pending_blueprint_id}`;
    if (pendingPreviewed.current.has(key)) return;
    pendingPreviewed.current.add(key);
    void previewSpaceTemplateActivation(pending.id, pending.pending_blueprint_id, creds).then(preview => {
      void loadTemplateSetupDraft(pending.id, pending.pending_blueprint_id!, preview, true).then(() => {
        setDependencyImports({});
        setActivationReview({ spaceId: pending.id, blueprintId: pending.pending_blueprint_id!, preview, extensionRequirementsReviewed: false });
        setCreatedSpaceId(pending.id);
        setCreateError(preview.ready ? null : `Template dependencies need attention: ${preview.blockers.join(", ")}`);
        setCreateOpen(true);
      });
    }).catch(error => {
      setCreateError(`Template preview is unavailable: ${error instanceof Error ? error.message : "retry the preview"}`);
      show("A Space Template is waiting for review. Refresh this page to retry its preview.");
    });
  }, [spaces, creds, createOpen, activationReview, show]);

  React.useEffect(() => {
    if (!creds) return;
    const active = spaces.filter((space) => space.space_status === "active");
    if (active.length === 0) { setActivities(null); return; }
    let cancelled = false;
    setActivityLoading(true);
    void Promise.all(active.map(async (space): Promise<SpaceActivity> => {
      try {
        const result = await getSpaceAnalytics(space.id, creds, "30d");
        return { space, runs: result.runs.total, credits: result.credits.used, successRate: result.runs.success_rate, failed: false };
      } catch {
        return { space, runs: 0, credits: 0, successRate: null, failed: true };
      }
    })).then((rows) => {
      if (!cancelled) setActivities(rows.sort((a, b) => b.runs - a.runs));
    }).finally(() => { if (!cancelled) setActivityLoading(false); });
    return () => { cancelled = true; };
  }, [spaces, session]);

  const visibleSpaces = query.trim()
    ? spaces.filter((space) => space.name.toLowerCase().includes(query.trim().toLowerCase()))
    : spaces;
  const totalRuns = activities?.reduce((total, row) => total + row.runs, 0) ?? 0;

  return (
    <div className="lpa-page lp-spaces-page">
      <div className="lpa-wrap">
      <Modal
        open={Boolean(needsSpaceFor) && !loading && !listFailed && spaces.length === 0}
        onClose={() => setNeedsSpaceFor(null)}
        title="Create your first Space"
        footer={<>
          <Button variant="ghost" onClick={() => setNeedsSpaceFor(null)}>Not now</Button>
          <Button onClick={() => { setNeedsSpaceFor(null); setCreateOpen(true); }}>Create a Space</Button>
        </>}
      >
        <p>
          {needsSpaceFor ? `${needsSpaceFor.charAt(0).toUpperCase()}${needsSpaceFor.slice(1).replace(/-/g, " ")} needs a Space. ` : ""}
          A Space is your workspace: its agents, projects, chats and files live there. Create one to continue.
        </p>
      </Modal>

      {view === "spaces" && <>
      <header className="lpa-head">
        <div>
          <h1>Spaces</h1>
          <p className="lpa-head-sub">
            {!loading && !listFailed && spaces.length > 0
              ? `${spaces.length} ${spaces.length === 1 ? "space" : "spaces"} · ${activityLoading && activities === null ? "…" : totalRuns.toLocaleString()} runs in the last 30 days`
              : "Each Space has its own bots, files and people."}
          </p>
        </div>
        <div className="lpa-head-end">
          <button type="button" className="lpa-btn lpa-btn-dark" onClick={() => { setCreateError(null); setActivationNotice(null); setCreatedSpaceId(null); setActivationReview(null); setCreateOpen(true); }}>
            <LiveIcon name="plus" size={15} /> New Space
          </button>
        </div>
      </header>
      <DiscoverNav />

      {!loading && !listFailed && spaces.length > 0 && (
        <label className="lpa-search">
          <LiveIcon name="search" size={15} />
          <span className="lpa-sr">Search spaces</span>
          <input type="search" aria-label="Search spaces" placeholder="Search spaces…" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
      )}

      <div className="lpa-grid-12">
        <section className="lpa-card" aria-labelledby="your-spaces-title">
          <div className="lpa-card-head">
            <h2 className="lpa-card-title" id="your-spaces-title">Your spaces</h2>
            {!loading && !listFailed && spaces.length > 0 && <span className="lpa-muted">{visibleSpaces.length}{query.trim() ? ` of ${spaces.length}` : ""}</span>}
          </div>
          {loading ? <p className="lpa-empty">Loading…</p>
            : listFailed ? (
              <div className="lpa-alert" role="alert">
                <span>Couldn&rsquo;t load your spaces. Your work is still there; this is a loading problem.</span>
                <button type="button" className="lpa-btn lpa-btn-sm" onClick={() => void refresh()}>Retry</button>
              </div>
            ) : spaces.length === 0 ? (
              // H4: a new account has no Space yet. Say what a Space is for and give one next step.
              <div className="lpa-first-run" data-testid="first-space-panel">
                <h3 className="lpa-first-run-title">Create your first Space</h3>
                <p className="lpa-muted">A Space holds your bots, files and people. You can start with one and add more later.</p>
                <button type="button" className="lpa-btn lpa-btn-dark" onClick={() => { setCreateError(null); setActivationNotice(null); setCreatedSpaceId(null); setActivationReview(null); setCreateOpen(true); }}>
                  <LiveIcon name="plus" size={15} /> Create my Space
                </button>
              </div>
            ) : visibleSpaces.length === 0 ? (
              <p className="lpa-empty">No space matches &ldquo;{query}&rdquo;.</p>
            ) : visibleSpaces.map((space) => {
              const templatePending = Boolean(space.pending_blueprint_id);
              const isActive = space.space_status === "active";
              const here = space.id === activeSpaceId;
              const activity = activities?.find((row) => row.space.id === space.id);
              return (
                <div key={space.id} className="lpa-space-row">
                  <span className="lpa-space-mark" style={{ background: botColor(space.id).hex }} aria-hidden="true">{initialOf(space.name)}</span>
                  <div className="lpa-rowtext">
                    <Link href={`/p/${product.slug}/spaces/${space.id}`} className="lpa-set-label">{space.name}</Link>
                    <div className="lpa-set-sub">
                      {space.role} · {isActive ? "active" : space.space_status}
                      {activity ? ` · ${activity.runs} runs this month` : ""}
                      {activity?.failed ? " · partial data" : ""}
                    </div>
                  </div>
                  <div className="lpa-tags">
                    {templatePending && <span className="lpa-tag lpa-tag-warn">Template review</span>}
                    {here
                      ? <span className="lpa-tag lpa-tag-good">You are here</span>
                      : <Link href={`/p/${product.slug}/spaces/${space.id}`} className="lpa-btn lpa-btn-sm">Switch</Link>}
                  </div>
                </div>
              );
            })}
        </section>

        <section className="lpa-card" aria-labelledby="space-people-title">
          <div className="lpa-card-head">
            <h2 className="lpa-card-title" id="space-people-title">People in {activeSpaceName || "this Space"}</h2>
            <Link href={`/p/${product.slug}/settings`} className="lpa-btn lpa-btn-sm">Invite</Link>
          </div>
          {!isChildSpace ? (
            <p className="lpa-empty">This is your personal Space. Open a shared Space to see who else works in it.</p>
          ) : members === null ? (
            <p className="lpa-empty">{membersFailed ? "Couldn’t load the people in this Space." : "Loading…"}</p>
          ) : members.length === 0 ? (
            <p className="lpa-empty">Nobody else has joined this Space yet.</p>
          ) : members.map((member) => {
            const name = member.display_name?.trim() || "Member";
            return (
              <div key={member.end_user_id} className="lpa-person-row">
                <span className="lpa-av" style={{ background: botColor(member.end_user_id).hex }} aria-hidden="true">{initialOf(name)}</span>
                <div className="lpa-rowtext">
                  <div className="lpa-set-label">{name}</div>
                  <div className="lpa-set-sub">Joined {new Date(member.joined_at).toLocaleDateString()}{member.status !== "active" ? ` · ${member.status}` : ""}</div>
                </div>
                <span className={`lpa-tag${member.role === "owner" ? " lpa-tag-ink" : ""}`}>{member.role}</span>
              </div>
            );
          })}
        </section>
      </div>

      </>}

      {view === "spaces" && activities && activities.length > 0 && (
        <section className="lpa-card">
          <h2 className="lpa-card-title">Space activity · last 30 days</h2>
            {activities.map((row, index) => (
              <Link key={row.space.id} href={`/p/${product.slug}/spaces/${row.space.id}`} className="lpa-space-row">
                <span className="lpa-space-mark" style={{ background: index === 0 ? "#17181c" : "#f5f5f2", color: index === 0 ? "#fff" : "#5f636b" }}>{index + 1}</span>
                <div className="lpa-rowtext">
                  <div className="lpa-set-label">{row.space.name}</div>
                  <div className="lpa-set-sub">{row.runs} runs · {row.credits.toLocaleString()} credits{row.successRate !== null ? ` · ${Math.round(row.successRate * 100)}% success` : ""}{row.failed ? " · partial data" : ""}</div>
                </div>
              </Link>
            ))}
        </section>
      )}

      {view === "templates" && <>
        <header className="lpa-head">
          <div>
            <h1>Space templates</h1>
            <p className="lpa-head-sub">Start a new Space with its bots, workflows and extensions already set up.</p>
          </div>
          <div className="lpa-head-end">
            <button type="button" className="lpa-btn lpa-btn-dark" onClick={() => { setTemplateId(""); setCreateError(null); setActivationNotice(null); setCreatedSpaceId(null); setActivationReview(null); setCreateOpen(true); }}>
              <LiveIcon name="plus" size={15} /> New Space
            </button>
          </div>
        </header>
        <DiscoverNav />
        <section className="lpa-card" aria-labelledby="space-templates-title">
          <h2 className="lpa-card-title" id="space-templates-title">Templates</h2>
          {loading ? <p className="lpa-empty" role="status">Loading templates…</p> : templates.length === 0 ? <p className="lpa-empty">No Space templates are published yet.</p> : <div className="lpa-mini-cards">
            {templates.map((template) => (
              <div key={template.id} className="lpa-mini">
                <div className="lpa-set-label">{template.name}</div>
                <div className="lpa-set-sub">{template.description || `By ${template.author_name}`}</div>
                <div className="lpa-tags">
                  <span className="lpa-tag">{template.price_cents === 0 ? "Free" : `$${(template.price_cents / 100).toFixed(2)}`}</span>
                  <span className="lpa-tag">by {template.author_name}</span>
                </div>
                {template.price_cents === 0 && <button type="button" className="lpa-btn lpa-btn-sm" onClick={() => { setTemplateId(template.id); setAssistantEmailMode(""); setCreateError(null); setActivationNotice(null); setCreatedSpaceId(null); setActivationReview(null); setCreateOpen(true); }}>Use template</button>}
              </div>
            ))}
          </div>}
        </section>
      </>}

      {view === "templates" && visibleSpaces.some(space => space.pending_blueprint_id && (space.role === "owner" || space.role === "admin")) && <section className="lpa-card">
        <h2 className="lpa-card-title">Template setup to finish</h2>
          {visibleSpaces.filter(space => space.pending_blueprint_id && (space.role === "owner" || space.role === "admin")).map(space => <div key={`${space.id}:${space.pending_blueprint_id}`} className="lpa-set-row">
            <div className="lpa-rowtext">
              <div className="lpa-set-label">{space.name}</div>
              <div className="lpa-set-sub">Space created; template activation is waiting for your review.</div>
            </div>
            <Button variant="secondary" disabled={openingPendingTemplate !== null} onClick={() => void reviewPendingTemplate(space)}>
              {openingPendingTemplate === space.id ? "Loading…" : "Review setup"}
            </Button>
          </div>)}
      </section>}

      {view === "templates" && visibleSpaces.some(space => space.role === "owner" || space.role === "admin") && <section className="lpa-card">
        <h2 className="lpa-card-title">Installed Space Templates</h2>
          {visibleSpaces.filter(space => space.role === "owner" || space.role === "admin").map(space => <div key={`template-status:${space.id}`} className="lpa-set-row">
            <div className="lpa-rowtext">
              <div className="lpa-set-label">{space.name}</div>
              <div className="lpa-set-sub">Review the pinned installed artifact and setup record.</div>
            </div>
            <Button variant="secondary" disabled={!creds || templateStatusLoading} onClick={() => void openTemplateStatus(space)}>
              {templateStatusLoading && templateStatusSpace?.id === space.id ? "Loading…" : "Template status"}
            </Button>
          </div>)}
      </section>}

      {view === "benchmarks" && <header className="lpa-head">
        <div>
          <h1>Model benchmarks</h1>
          <p className="lpa-head-sub">What each model is good at and what it costs.</p>
        </div>
      </header>}
      {view === "benchmarks" && <DiscoverNav />}
      {view === "benchmarks" && <section className="lpa-card">
      <h2 className="lpa-card-title">Model benchmarks</h2>
      <p className="lpa-card-sub">
        Model strengths and costs based on measured Naelao runs where available, otherwise published estimates.
      </p>
      {planCatalog && <>
        <p className="lpa-card-sub">
          Your {planCatalog.plan_tier} plan's 10 recommended models. Prices are USD per 1M input / output tokens at the cheapest provider (snapshot {planCatalog.plan_snapshot_date}).
        </p>
        <div className="lpa-mini-cards" data-testid="plan-model-benchmarks">
          {planCatalog.plan_models.map((entry) => (
            <div key={entry.model} className="lpa-mini">
              <div className="lpa-set-label">{entry.label}{entry.model === planCatalog.default_model && <span className="lpa-tag lpa-tag-ink" style={{ marginLeft: 6 }}>Default</span>}</div>
              <div className="lpa-set-sub">Best for: {entry.bestFor}</div>
              <div className="lpa-tags">
                <Badge color="blue">{formatUsdPer1M(entry.listInUsdPer1M)} in / {formatUsdPer1M(entry.listOutUsdPer1M)} out</Badge>
                <Badge color="green">{Math.round(entry.contextLength / 1000)}k context</Badge>
              </div>
            </div>
          ))}
        </div>
        <button type="button" className="lpa-linkbtn" onClick={() => setShowCatalogDialog(true)}>Show more models</button>
        {showCatalogDialog && <ShowMoreModelsDialog catalog={planCatalog} selectedModel={planCatalog.default_model} browseOnly onSelect={() => undefined} onClose={() => setShowCatalogDialog(false)} />}
      </>}
      {!planCatalog && <><div className="lpa-mini-cards">
        {(showAllModels ? listModelBenchmarks() : listModelBenchmarks().slice(0, 6)).map((benchmark) => (
          <div key={benchmark.id} className="lpa-mini">
            <div className="lpa-set-label">{modelLabel(benchmark.id)}{benchmark.id === DEFAULT_WORKING_MODEL && <span className="lpa-tag lpa-tag-ink" style={{ marginLeft: 6 }}>Default</span>}</div>
            <div className="lpa-set-sub">{benchmark.strengths[0]}</div>
            <div className="lpa-tags">
              <Badge color={COST_TIER_BADGE[benchmark.costTier]}>{COST_TIER_LABEL[benchmark.costTier]}</Badge>
              {benchmark.costBasis === "estimated" && <Badge color="blue">Estimated cost</Badge>}
              {benchmark.eval && <Badge color={benchmark.eval.usable.startsWith("0") ? "amber" : "green"}>{benchmark.eval.usable} usable · {benchmark.eval.avgScore.toFixed(2)}/10</Badge>}
              {benchmark.neuronsPerRun !== undefined && <Badge color="blue">~{benchmark.neuronsPerRun} neurons/run</Badge>}
              {benchmark.usdPerRun !== undefined && <Badge color="blue">~${benchmark.usdPerRun.toFixed(5)}/eval run</Badge>}
            </div>
            {benchmark.axes && Object.keys(benchmark.axes).length > 0 && (
              <div className="lpa-tags">
                {Object.entries(benchmark.axes).map(([axis, result]) => <span key={axis} className="lpa-tag" title={result.note ?? `${result.passed} of ${result.total} checks passed`}>{AXIS_LABEL[axis] ?? axis} {result.passed}/{result.total}</span>)}
              </div>
            )}
            <p className="lpa-set-sub">{benchmark.eval ? benchmark.eval.note : `Best for: ${benchmark.bestFor[0]}`}</p>
          </div>
        ))}
      </div>
      {!showAllModels && listModelBenchmarks().length > 6 && <Button variant="secondary" onClick={() => setShowAllModels(true)}>Show all {listModelBenchmarks().length} models</Button>}</>}
      </section>}

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title={activationReview ? "Review Space Template" : "Create a Space"} footer={activationReview ? <>
        <Button variant="secondary" onClick={() => { setCreateOpen(false); setActivationReview(null); }}>Later</Button>
        {!activationReview.runtimeProfileOutcome && activationReview.preview.setup_fields.length > 0 && <Button variant="secondary" onClick={() => void saveCurrentTemplateDraft()} disabled={savingSetupDraft}>
          {savingSetupDraft ? "Saving draft…" : setupDraftNeedsReplacement ? "Replace saved draft" : "Save setup for later"}
        </Button>}
        {!activationReview.runtimeProfileOutcome && <Button onClick={() => void confirmTemplateActivation()} disabled={!activationReview.preview.ready || activatingTemplate
          || (activationReview.preview.extension_requirements.knowledge.length + activationReview.preview.extension_requirements.actions.length > 0 && activationReview.extensionRequirementsReviewed !== true)}>{activatingTemplate ? "Installing…" : "Approve and install"}</Button>}
        {activationReview.runtimeProfileOutcome && activationReview.runtimeProfileOutcome.applied.every(item => item.status === "applied") && <Button onClick={() => void continueAfterTemplateActivation()}>
          {activationReview.preview.extension_requirements.knowledge.some(requirement => requirement.access === "owner_published_external") ? "Continue setup" : "Open Space"}
        </Button>}
      </> : createdSpaceId ? <Button onClick={() => window.location.assign(`/p/${product.slug}/spaces/${createdSpaceId}`)}>Open Space</Button> : <><Button variant="secondary" type="button" onClick={() => setCreateOpen(false)}>Cancel</Button><Button onClick={() => void handleCreate()} disabled={creating || !newSpaceName.trim()}>{creating ? "Creating…" : "Create Space"}</Button></>}>
        <form onSubmit={handleCreate} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {!activationReview && <>
            <label style={{ fontSize: 12 }}>Name<FormInput autoFocus maxLength={100} placeholder="What is this Space for?" value={newSpaceName} onChange={(event) => setNewSpaceName(event.target.value)} required /></label>
            {templates.some((template) => template.price_cents === 0) && (
              <label style={{ fontSize: 12 }}>Space Template (optional)<FormSelect value={templateId} onChange={(event) => {setTemplateId(event.target.value);setAssistantEmailMode("");}}>
                <option value="">Start with a blank Space</option>
                {templates.filter((template) => template.price_cents === 0).map((template) => <option key={template.id} value={template.id}>{template.name} · by {template.author_name}</option>)}
              </FormSelect></label>
            )}
            {selectedTemplate && <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 10, fontSize: 11.5 }}>
              <strong>Template prerequisites</strong>
              {selectedTemplate.planGatedFeatures?.length ? <div style={{ marginTop: 5 }}>
                Plan-gated features: {selectedTemplate.planGatedFeatures.join(", ")}. Availability depends on the Space subscription plan; this preview does not verify the current plan’s entitlement.
              </div> : null}
              {selectedTemplate.requirements ? <>
                <div style={{ marginTop: 5 }}>Required extensions: {selectedTemplate.requirements.extensions.length
                  ? selectedTemplate.requirements.extensions.map(item => `${item.id}${item.version ? ` v${item.version}` : " (version pin missing)"}`).join(", ") : "none declared"}</div>
                <div>Setup credentials: {selectedTemplate.requirements.credentials.length
                  ? selectedTemplate.requirements.credentials.map(item => `${item.name} (${item.required ? "required" : "optional"}) — ${item.description}`).join("; ") : "none declared"}</div>
                <div>Project runtimes: {selectedTemplate.requirements.runtimes.length
                  ? selectedTemplate.requirements.runtimes.map(item => `${item.project_id} · ${item.id}${item.required ? " (required)" : " (optional)"}${item.capabilities.length ? ` [${item.capabilities.join(", ")}]` : ""}`).join("; ") : "none declared"}</div>
                {selectedTemplate.requirements.runtime_profiles?.length ? <div>Runtime size: {selectedTemplate.requirements.runtime_profiles.map(item => `${item.project_id} · ${item.image_profile}${item.size_profile ? ` (${item.size_profile})` : ""}${item.minimum_plan && item.minimum_plan !== "free" ? ` needs the ${item.minimum_plan} plan or higher` : ""}${item.credits_per_hour !== null ? `, about ${item.credits_per_hour} credits per hour while running` : ""}${item.required ? "" : " (optional)"}`).join("; ")}</div> : null}
              </> : <p style={{ margin: "5px 0 0" }}>This marketplace listing does not include prerequisite details.</p>}
              <p style={{ margin: "6px 0 0", color: "var(--text3)" }}>This is the template’s declared setup. Naelao checks availability and asks you to review access before activation.</p>
            </div>}
            <p style={{ margin: 0, fontSize: 12, color: "var(--text3)" }}>You can install additional extensions and configure the Space after it is created.</p>
          </>}
          {createError && <p role="alert" style={{ margin: 0, fontSize: 12, color: "#dc2626" }}>{createError}</p>}
          {activationNotice && activationReview && <p role="status" style={{ margin: 0, fontSize: 12, color: "var(--text3)" }}>
            {activationNotice} <a href={`/p/${product.slug}/spaces/${activationReview.spaceId}?next=settings`}>Open Space Settings</a>.
          </p>}
          {activationReview && <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 12, fontSize: 12 }}>
            <strong>{activationReview.runtimeProfileOutcome ? "Template installed" : activationReview.preview.ready ? "Ready for your approval" : "Cannot install yet"}</strong>
            <p>{activationReview.runtimeProfileOutcome ? "The template is installed. Runtime profile outcomes are shown below; recovery will not repeat activation." : "This preview made no changes and granted no access."}</p>
            <strong>Extensions</strong>
            {activationReview.preview.dependencies.length ? <ul>{activationReview.preview.dependencies.map(item => <li key={item.extension_id}>
              <strong>{item.extension_id}: {item.status}</strong>{item.required_version ? ` (requires ${item.required_version}${item.available_version ? `; available ${item.available_version}` : ""})` : item.status === "version_unpinned" ? " (pin an exact release before installing this template)" : ""}{item.required_digest ? ` · SHA-256 ${item.required_digest.slice(0, 12)}${item.available_digest && item.available_digest !== item.required_digest ? ` (available ${item.available_digest.slice(0, 12)})` : ""}` : ""}
              {item.status === "installed" && <p style={{ margin: "5px 0 8px 12px" }}><a href={`/p/${product.slug}/spaces/${encodeURIComponent(activationReview.spaceId)}?next=extensions`} target="_blank" rel="noopener noreferrer">Review this Space’s installed extension settings and dashboards in a new tab</a>. Return here afterward; this template is still awaiting activation.</p>}
              {item.summary && <div style={{ margin: "4px 0 8px 12px", color: "var(--text3)" }}>
                <div>Declared extension surface only; host grants and per-operation checks still control what can run.</div>
                {item.summary.primitives.length > 0 && <div>Components: {item.summary.primitives.map(part => `${part.kind} ${part.id}${part.scope ? ` [${part.scope}]` : ""}${part.provider ? ` [${part.provider}]` : ""}`).join(", ")}</div>}
                {item.summary.primitives.map(part => <div key={`${part.kind}:${part.id}`} style={{ marginLeft: 10 }}>
                  <strong>{part.kind} {part.id}:</strong> {[...(part.tools?.map(tool => `tool ${tool}`) ?? []), ...(part.gadget_reads?.map(grant => `read ${grant.gadget_id}.${grant.tables.join("/")}`) ?? []), ...part.capabilities.map(capability => `capability ${capability}`), ...part.permissions.map(permission => `access ${permission}`), ...(part.inbound_events?.map(event => `in ${event}`) ?? []), ...(part.outbound_events?.map(event => `out ${event}`) ?? [])].join(", ") || "no declared actions"}
                  {part.resources && ` · ${part.resources.cpu_cores} CPU / ${part.resources.memory_mb} MiB / ${part.resources.timeout_seconds}s`}{part.network_policy && ` · network ${part.network_policy}`}
                </div>)}
                {item.summary.capabilities.length > 0 && <div>Capabilities: {item.summary.capabilities.join(", ")}</div>}
                {item.summary.permissions.length > 0 && <div>Requested access: {item.summary.permissions.join(", ")}</div>}
                {item.summary.commands.length > 0 && <div>Commands: {item.summary.commands.join(", ")}</div>}
                {item.summary.background_jobs.length > 0 && <div>Background jobs: {item.summary.background_jobs.map(job => `${job.id}${job.schedule ? ` (${job.schedule})` : ""} · ${job.memory_scope}`).join(", ")}</div>}
                {item.summary.widgets.length > 0 && <div>Chat widgets: {item.summary.widgets.map(widget => `${widget.event} → ${widget.component}`).join(", ")}</div>}
                {item.summary.connections.length > 0 && <div>Connections: {item.summary.connections.map(connection => `${connection.provider}/${connection.id} (${connection.required ? "required" : "optional"}) — ${connection.purpose}`).join("; ")}</div>}
                {item.summary.knowledge.length > 0 && <div>Knowledge: {item.summary.knowledge.map(item => `${item.purpose} (${item.access})`).join("; ")}</div>}
                {item.summary.shared_filesystem.length > 0 && <div>Shared files: {item.summary.shared_filesystem.map(grant => `${grant.path} (${grant.access})`).join(", ")}</div>}
                {item.summary.approved_shared_filesystem && item.summary.approved_shared_filesystem.length > 0 && <div>Currently approved: {item.summary.approved_shared_filesystem.map(grant => `${grant.path} (${grant.access})`).join(", ")}</div>}
                {item.summary.shared_filesystem.length > 0 && <div style={{ borderTop: "1px solid var(--border)", marginTop: 6, paddingTop: 6 }}>
                  <div>{item.status === "installed" ? "Review existing shared-file grants. Existing access stays unless you replace it here." : "Optional shared-file access. Nothing is granted unless selected."}</div>
                  {item.summary.shared_filesystem.map(grant => <label key={grant.path} style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 5 }}>
                    <span style={{ flex: 1 }}>{grant.path}</span>
                    <select aria-label={`Access for ${item.extension_id} ${grant.path}`} value={activationReview.filesystemGrantSelections?.[item.extension_id]?.[grant.path] ?? (item.status === "installed" ? "KEEP" : "NONE")}
                      onChange={event => setActivationReview(current => current ? { ...current, filesystemGrantSelections: {
                        ...current.filesystemGrantSelections,
                        [item.extension_id]: { ...current.filesystemGrantSelections?.[item.extension_id], [grant.path]: event.target.value as "KEEP" | "NONE" | "READ" | "READ_WRITE" },
                      } } : current)}>
                      {item.status === "installed" && <option value="KEEP">Keep current</option>}
                      <option value="NONE">No access</option>
                      <option value="READ">Read only</option>
                      {grant.access === "READ_WRITE" && <option value="READ_WRITE">Read and write</option>}
                    </select>
                  </label>)}
          {selectedTemplate&&<label style={{fontSize:12}}>Assistant email setup<FormSelect aria-label="Template assistant email setup" value={assistantEmailMode} onChange={event=>setAssistantEmailMode(event.target.value as typeof assistantEmailMode)}>
            <option value="">Use the template default</option><option value="none">No automatic inbox</option><option value="naelao_managed">Naelao managed · quote required</option><option value="user_connected">I’ll connect my AgentMail account</option>
          </FormSelect><small style={{display:"block",color:"var(--text3)"}}>You can choose before installation. A managed inbox is not created or charged during install; an owner must review and confirm its current exact quote afterward. Connecting your own AgentMail inbox has no Naelao inbox rental charge.</small></label>}
                </div>}
                {item.summary.worker_roles.length > 0 && <div>Worker roles: {item.summary.worker_roles.map(role => `${role.id} (${role.execution}/${role.invocation}; ${role.primitive_ids.join(", ") || "no primitives"}${role.gadget_actions.length ? `; ${role.gadget_actions.map(action => `${action.gadget_id} ${action.operations.join("/")} on ${action.tables.join(",")}`).join("; ")}` : ""})`).join("; ")}</div>}
              </div>}
              {item.status === "unavailable" && item.required_version && (() => {
                const progress = dependencyImports[item.extension_id] ?? { sourceSpaceId: "" };
                const sourceSpaces = spaces.filter(space => space.id !== activationReview.spaceId && space.membership_status === "active"
                  && space.space_status === "active" && (space.role === "owner" || space.role === "admin"));
                const importReview = progress.importReview;
                const installReview = progress.installReview;
                const busy = dependencyImportBusy === item.extension_id;
                return <section style={{ margin: "10px 0 4px 12px", padding: 10, border: "1px solid var(--border)", borderRadius: 8 }}>
                  <strong>Import this exact release from another Space</strong>
                  <p style={{ color: "var(--text3)", margin: "4px 0 8px" }}>Choose an active Space in this tenant where you are an owner or admin. Naelao verifies the signed dependency closure and required pin before any copy. Cross-tenant seller artifacts still need an authorized listing entitlement.</p>
                  <label style={{ display: "grid", gap: 4 }}>Source Space
                    <select aria-label={`Package source Space for ${item.extension_id}`} value={progress.sourceSpaceId}
                      onChange={event => patchDependencyImport(item.extension_id, { sourceSpaceId: event.target.value,
                        importReview: undefined, importedPackages: undefined, installReview: undefined, notice: undefined })}>
                      <option value="">Choose a Space…</option>{sourceSpaces.map(space => <option key={space.id} value={space.id}>{space.name} · {space.id}</option>)}
                    </select>
                  </label>
                  {sourceSpaces.length === 0 && <p role="status">No other active Space where you are an owner or admin is available in this account.</p>}
                  <Button type="button" variant="secondary" disabled={busy || dependencyImportBusy !== null || !progress.sourceSpaceId}
                    onClick={() => void reviewTemplateDependencyImport(item.extension_id)}>{busy ? "Verifying signed release…" : importReview ? "Refresh package review" : `Review ${item.extension_id}@${item.required_version}`}</Button>
                  {importReview && <div style={{ marginTop: 8 }}>
                    <p>Source {importReview.source_space_id} → destination {importReview.destination_space_id} · exact root {importReview.extension_id}@{importReview.version}
                      {item.required_digest ? ` · required manifest SHA-256 ${item.required_digest}` : " · this template pins the exact version but does not record a manifest digest"}</p>
                    <ul>{importReview.packages.map(pkg => <li key={`${pkg.extension_id}@${pkg.version}`}>
                      {pkg.extension_id}@{pkg.version} · publisher {pkg.publisher_id} / key {pkg.publisher_key_id} · manifest {pkg.manifest_sha256} · artifacts {pkg.artifact_sha256} · signature verified
                    </li>)}</ul>
                    <p>This review is read-only. Import copies immutable signed package bytes and release metadata; it does not install packages or grant folder access.</p>
                    <Button type="button" disabled={busy || dependencyImportBusy !== null || importReview.expires_at <= Date.now()}
                      onClick={() => void importTemplateDependency(item.extension_id)}>{busy ? "Importing package closure…" : "Import reviewed package closure"}</Button>
                  </div>}
                  {progress.importedPackages && <p role="status" style={{ marginTop: 8 }}>Imported or verified immutable releases: {progress.importedPackages.join(", ") || "none"}. A partial response can be retried through the same package review.</p>}
                  <Button type="button" variant="secondary" disabled={busy || dependencyImportBusy !== null}
                    onClick={() => void reviewTemplateDependencyInstall(item.extension_id)}>{busy ? "Reviewing destination…" : progress.importedPackages || installReview ? "Refresh destination install review" : "Check for an exact release already imported here"}</Button>
                  {installReview && <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px solid var(--border)" }}>
                    <strong>Destination install review · {installReview.requested_package.extension_id}@{installReview.requested_package.version}</strong>
                    {[installReview.requested_package, ...installReview.dependency_packages].map(pkg => <div key={`${pkg.extension_id}@${pkg.version}`} style={{ marginTop: 6 }}>
                      <strong>{pkg.extension_id}@{pkg.version}</strong> · {pkg.publisher_id}/{pkg.publisher_key_id} · manifest {pkg.manifest_sha256} · {pkg.publisher_signature_verified ? "signature verified" : "signature not verified"} · {pkg.installed_state}
                      <div>Permissions: {pkg.permissions.join(", ") || "none"}. Capabilities: {pkg.capabilities.join(", ") || "none"}.</div>
                      <div>Folder access requested: {pkg.shared_filesystem.map(grant => `${grant.path} (${grant.access})`).join(", ") || "none"}; this setup flow grants none.</div>
                      <div>Provider connections: {pkg.connections.map(connection => `${connection.provider}/${connection.id}${connection.required ? " (required)" : " (optional)"}`).join(", ") || "none"}.</div>
                    </div>)}
                    {installReview.unavailable_dependencies.map(dep => <p key={`${dep.extension_id}@${dep.version}`} role="alert">{dep.extension_id}@{dep.version}: {dep.error}</p>)}
                    {!installReview.dependency_resolution.resolved && <p role="alert">Dependency resolution failed: {installReview.dependency_resolution.error}.</p>}
                    <p>Installation is a separate owner action. This flow grants no shared-folder access. After install, refresh the template preview to check every required pin again.</p>
                    {installReview.ready_to_install && installReview.review_token
                      ? <Button type="button" disabled={busy || dependencyImportBusy !== null || installReview.review_expires_at !== undefined && installReview.review_expires_at <= Date.now()}
                        onClick={() => void installTemplateDependency(item.extension_id)}>{busy ? "Installing exact release…" : "Install reviewed exact release"}</Button>
                      : <p role="status">Resolve the install-review blockers before installation.</p>}
                  </div>}
                  {progress.notice && <p role="status" style={{ color: "var(--text3)" }}>{progress.notice}</p>}
                </section>;
              })()}
              {item.status === "version_mismatch" && <p role="alert" style={{ marginLeft: 12 }}>A different version is already installed. This import flow will not replace an installed version; review the supported update path first.</p>}
            </li>)}</ul> : <p>None required</p>}
            <strong>Bot runtimes</strong>
            {activationReview.preview.runtime_requirements.length ? <ul>{activationReview.preview.runtime_requirements.map(item => <li key={`${item.project_id}:${item.runtime_id}`}>{item.project_id} · {item.runtime_id}: {item.status === "installable" ? "will install after approval" : item.status} ({item.reason}){item.required ? item.status === "installable" ? " · required" : " · required; install is blocked" : " · optional; omitted from this install"}{item.project_slots_required !== undefined && item.project_slots_limit !== undefined ? ` · ${item.project_slots_required} of ${item.project_slots_limit} bot container slots planned` : ""}{item.resources ? ` · ${item.resources.cpu_cores} CPU cores / ${item.resources.memory_mb} MiB combined declared resources` : ""}</li>)}</ul> : <p>None declared</p>}
            <strong>Connections to set up</strong>
            {activationReview.preview.setup_credentials.length ? <ul>{activationReview.preview.setup_credentials.map(item => <li key={item.name}>{item.name}{item.required ? " (required)" : " (optional)"}: {item.description}</li>)}</ul> : <p>None required</p>}
            {activationReview.preview.setup_fields.length > 0 && <section style={{ borderTop: "1px solid var(--border)", marginTop: 10, paddingTop: 10 }}>
              <strong>Template setup · schema v{activationReview.preview.setup_schema_version}</strong>
              <p style={{ color: "var(--text3)" }}>These values are saved with this Space Template installation. Do not enter passwords, API keys, tokens, or provider credentials here; use the host connection setup instead.</p>
              {setupDraftStatus && <p role="status" style={{ color: setupDraftNeedsReplacement ? "#b45309" : "var(--text3)" }}>{setupDraftStatus}</p>}
              {activationReview.preview.setup_fields.map(group => <fieldset key={group.project_id} style={{ border: 0, padding: 0, margin: "10px 0" }}>
                <legend style={{ fontWeight: 600 }}>{group.project_name}</legend>
                {group.fields.filter(field => isBlueprintSetupFieldVisible(group.fields, field, setupValues[group.project_id] ?? {})).map(field => <TemplateSetupInput key={`${group.project_id}:${field.id}`} projectId={group.project_id} field={field}
                  value={setupValues[group.project_id]?.[field.id]} onChange={value => setSetupValues(current => {
                    const projectValues = { ...current[group.project_id] };
                    if (value === undefined) delete projectValues[field.id]; else projectValues[field.id] = value;
                    for (const candidate of group.fields) if (!isBlueprintSetupFieldVisible(group.fields, candidate, projectValues)) delete projectValues[candidate.id];
                    const next = { ...current };
                    if (Object.keys(projectValues).length) next[group.project_id] = projectValues; else delete next[group.project_id];
                    return next;
                  })} />)}
              </fieldset>)}
            </section>}
            {activationReview.preview.coordination_defaults && activationReview.preview.coordination_policy_current && <section style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 10, margin: "8px 0" }}>
              <strong>Space coordination default</strong>
              <p style={{ margin: "4px 0", color: "var(--text3)" }}>
                This signed template suggests {activationReview.preview.coordination_defaults.memberFactsEnabled === true ? "allowing owners and admins to publish explicitly approved coordination facts to Space members" : "keeping new member-visible coordination facts disabled"}. These facts are advisory summaries; this setting never grants access to project files or services. Existing approved facts keep their individual visibility.
              </p>
              {activationReview.preview.coordination_policy_current.revision > 0
                ? <p role="status">This Space already has owner-configured coordination policy revision {activationReview.preview.coordination_policy_current.revision} ({activationReview.preview.coordination_policy_current.member_facts_enabled ? "member publication enabled" : "member publication disabled"}). The template will preserve it.</p>
                : !activationReview.preview.coordination_defaults.memberFactsEnabled && activationReview.preview.coordination_policy_current.active_member_facts > 0
                  ? <p role="status">Member publication is already disabled. {activationReview.preview.coordination_policy_current.active_member_facts} previously approved member facts remain visible; review and unpublish them individually before changing policy.</p>
                  : <label style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                    <input type="checkbox" checked={activationReview.applyCoordinationDefault === true}
                      onChange={event => setActivationReview(current => current ? { ...current, applyCoordinationDefault: event.target.checked } : current)} />
                    <span>Apply this suggested default to new member-visible coordination facts now. This requires explicit owner/admin approval and can be changed later in Space Settings.</span>
                  </label>}
            </section>}
            {activationReview.preview.coordination_defaults?.singletonCapabilityKeys && activationReview.preview.coordination_singleton_policy_current && <section style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 10, margin: "8px 0" }}>
              <strong>Suggested singleton rules for coordination facts</strong>
              <p style={{ margin: "4px 0", color: "var(--text3)" }}>
                This signed template suggests one active approved registry fact for each exact key: {activationReview.preview.coordination_defaults.singletonCapabilityKeys.join(", ")}. This rule covers coordination facts only; it does not reserve provider resources or grant access. You can change the policy later in Space Settings.
              </p>
              {activationReview.preview.coordination_singleton_policy_current.revision > 0
                ? <p role="status">This Space already has owner-configured singleton policy revision {activationReview.preview.coordination_singleton_policy_current.revision} ({activationReview.preview.coordination_singleton_policy_current.singleton_capability_keys.join(", ") || "no keys enforced"}). The template will preserve it.</p>
                : <label style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                  <input type="checkbox" checked={activationReview.applyCoordinationSingletonDefault === true}
                    onChange={event => setActivationReview(current => current ? { ...current, applyCoordinationSingletonDefault: event.target.checked } : current)} />
                  <span>Apply these exact singleton rules to approved coordination facts now. This requires explicit owner/admin approval and will not replace an existing policy.</span>
                </label>}
            </section>}
            {activationReview.preview.business_roles.length > 0 && <section style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 10, margin: "8px 0" }}>
              <strong>Template business-role proposals · no grants applied</strong>
              <p style={{ margin: "4px 0", color: "var(--text3)" }}>These role requests are checked against this Space’s current trusted package declarations. Requested and declared actions are shown separately; role permissions remain ineffective until a reviewed role-grant system is available. This preview does not estimate service costs or evaluate independent access granted elsewhere.</p>
              {activationReview.preview.business_roles.map(role => <div key={role.id} style={{ borderTop: "1px solid var(--border)", marginTop: 8, paddingTop: 8 }}>
                <strong>{role.name.en ?? role.id}</strong>{role.recommended_space_role && <span> · recommends Space {role.recommended_space_role}</span>}
                {role.description?.en && <p>{role.description.en}</p>}
                {role.resource_reviews.length ? <ul>{role.resource_reviews.map((review, index) => <li key={`${role.id}:${index}`}>
                  <code>{JSON.stringify(review.resource)}</code> · {review.availability === "declared_only" ? "package declares this Knowledge symbol; published target data was not checked" : review.availability} · requested: {review.requested_actions.join(", ")} · package-declared match: {review.declared_actions.join(", ") || "none"} · effective role actions: none · cost: unavailable ({review.cost_reason})
                </li>)}</ul> : <p>No resource permissions requested.</p>}
                <p role="status">Proposal only. No membership, invitation, permission, assistant access, or spending mandate was created.</p>
              </div>)}
            </section>}
            <strong>Assistant channel availability defaults</strong>
            {activationReview.preview.assistant_channel_defaults
              && (activationReview.preview.assistant_channel_defaults.spaceAssistant || activationReview.preview.assistant_channel_defaults.projectAssistants)
              ? <ul>{(["spaceAssistant", "projectAssistants"] as const).map(scope => {
                const defaults = activationReview.preview.assistant_channel_defaults?.[scope];
                if (!defaults) return null;
                const settings = [
                  ...Object.entries(defaults.enabled ?? {}).map(([channel, available]) => `${channel}: ${available ? "available by default" : "unavailable by default"}`),
                  ...(defaults.phonePrompt ? [`phone setup prompt: ${defaults.phonePrompt}`] : []),
                ];
                return settings.length ? <li key={scope}>{scope === "spaceAssistant" ? "Space Assistant" : "Bot Assistants"}: {settings.join("; ")}</li> : null;
              })}</ul>
              : <p>No template channel defaults; platform defaults apply.</p>}
            <p>These preferences do not connect provider accounts, provision phone numbers or email addresses, or authorize spending. You can review connections and change channel preferences after installation.</p>
            <strong>Extension provider connections</strong>
            {activationReview.preview.extension_connections.length ? <ul>{activationReview.preview.extension_connections.map(connection => <li key={`${connection.extension_id}:${connection.connection_id}`}>
              {connection.extension_id} · {connection.provider}/{connection.connection_id}: {connection.required ? "required" : "optional"} · {connection.required ? "Space-wide provider connection is not supported yet" : "optional provider connection is also unsupported for Space-wide extensions"} — {connection.purpose}
            </li>)}</ul> : <p>None declared</p>}
            {(activationReview.preview.extension_requirements.knowledge.length > 0 || activationReview.preview.extension_requirements.actions.length > 0) && <section style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 10, margin: "8px 0" }}>
              <strong>Signed package knowledge and action requirements</strong>
              <p style={{ margin: "4px 0", color: "var(--text3)" }}>These references are checked against the exact trusted package declarations. You can record which declared collection you intend to grant in each new Bot. This is only a setup choice: activation creates no Knowledge grant. After activation, publish that exact collection in each Bot and explicitly save Bot access; the server rechecks the active signed declaration and current publication then. Unselected IDs remain empty. Provider connections and other permissions remain separate approvals.</p>
              {activationReview.preview.extension_requirements.knowledge.some(item => item.access === "owner_published_external") && <div style={{ display: "grid", gap: 10, margin: "10px 0" }}>
                <strong>Bot Knowledge choices</strong>
                {activationReview.preview.projects.map(project => <fieldset key={project.project_id} style={{ border: "1px solid var(--border)", borderRadius: 6, padding: 8 }}>
                  <legend>{project.project_name}</legend>
                  {activationReview.preview.extension_requirements.knowledge.filter(item => item.access === "owner_published_external").map(item => {
                    const selected = activationReview.projectKnowledgeSelections?.[project.project_id]?.[item.extension_id] ?? [];
                    const checked = selected.includes(item.knowledge_id);
                    return <label key={`${project.project_id}:${item.extension_id}:${item.knowledge_id}`} style={{ display: "flex", gap: 8, alignItems: "flex-start", margin: "6px 0", fontSize: 13 }}>
                      <input type="checkbox" checked={checked} onChange={event => setActivationReview(current => {
                        if (!current) return current;
                        const next = { ...(current.projectKnowledgeSelections ?? {}) };
                        const projectSelections = { ...(next[project.project_id] ?? {}) };
                        const extensionSelections = new Set(projectSelections[item.extension_id] ?? []);
                        if (event.target.checked) extensionSelections.add(item.knowledge_id); else extensionSelections.delete(item.knowledge_id);
                        if (extensionSelections.size) projectSelections[item.extension_id] = [...extensionSelections].sort(); else delete projectSelections[item.extension_id];
                        if (Object.keys(projectSelections).length) next[project.project_id] = projectSelections; else delete next[project.project_id];
                        return { ...current, projectKnowledgeSelections: next };
                      })} />
                      <span>{item.extension_id} · {item.knowledge_id} — {item.purpose}{item.required ? " · required by template" : " · optional"}</span>
                    </label>;
                  })}
                </fieldset>)}
              </div>}
              {activationReview.preview.extension_requirements.knowledge.length > 0 && <><strong>Knowledge</strong><ul>{activationReview.preview.extension_requirements.knowledge.map(item => <li key={`${item.extension_id}:${item.knowledge_id}`}>
                {item.extension_id} · {item.knowledge_id} · {item.access} · {item.status}{item.required ? " · required" : " · optional"} — {item.purpose}{item.package_purpose ? ` (package: ${item.package_purpose})` : ""}
              </li>)}</ul></>}
              {activationReview.preview.extension_requirements.actions.length > 0 && <><strong>Actions</strong><ul>{activationReview.preview.extension_requirements.actions.map(item => <li key={`${item.extension_id}:${item.primitive_id}:${item.scope}:${item.resource}:${item.action}`}>
                {item.extension_id} · {item.primitive_id} · {item.scope}:{item.resource}:{item.action} · {item.status}{item.required ? " · required" : " · optional"} — {item.purpose}
              </li>)}</ul></>}
              <label style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                <input type="checkbox" checked={activationReview.extensionRequirementsReviewed === true}
                  onChange={event => setActivationReview(current => current ? { ...current, extensionRequirementsReviewed: event.target.checked } : current)} />
                <span>I reviewed these exact signed package requirements. This confirmation records template setup review and does not grant permissions or knowledge access.</span>
              </label>
            </section>}
            {(activationReview.preview.subspace_roles ?? []).length > 0 && <section style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 10, margin: "8px 0" }}>
              <strong>Sub-space role mapping</strong>
              <p style={{ margin: "4px 0", color: "var(--text3)" }}>Optionally map each template role to one of this Space’s sub-spaces. Unmapped roles are skipped.</p>
              {(activationReview.preview.subspace_roles ?? []).map(role => <label key={role.key} style={{ display: "block", marginTop: 8 }}>
                <span>{role.name}</span>
                <select value={activationReview.subspaceRoleBindings?.[role.key] ?? ""} onChange={event => {
                  const value = event.target.value;
                  setActivationReview(current => {
                    if (!current) return current;
                    const next = { ...(current.subspaceRoleBindings ?? {}) };
                    if (value) next[role.key] = value; else delete next[role.key];
                    return { ...current, subspaceRoleBindings: next };
                  });
                }}>
                  <option value="">Don't map</option>
                  {(activationReview.preview.subspace_mapping_options ?? []).map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
                </select>
              </label>)}
            </section>}
            {activationReview.preview.runtime_profiles?.length ? <section aria-label="Bot runtime profile preview" style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 10, margin: "8px 0" }}>
              <strong>Bot runtime profiles</strong>
              <p style={{ margin: "4px 0", color: "var(--text3)" }}>The approved image and size are applied only after you approve installation. Runtime allocation and usage are subject to the Space plan and current runtime controls.</p>
              <ul>{activationReview.preview.runtime_profiles.map(item => <li key={`${item.project_index}:${item.project_id}`}>
                <strong>{item.project_id}</strong> · {item.status === "selected" ? "selected" : item.status === "downgraded" ? "default runtime will be kept" : "blocked"}
                {item.status === "selected" && item.size_profile ? ` · ${item.image_profile} / ${item.size_profile}` : item.status === "blocked" ? ` · ${item.reason ?? "unavailable"}` : ""}
                {item.required ? " · required" : " · optional"}{item.minimum_plan && item.minimum_plan !== "free" ? ` · plan floor ${item.minimum_plan}` : ""}
                {item.credits_per_hour !== null && item.credits_per_hour !== undefined ? ` · ${item.credits_per_hour.toLocaleString()} credits/hour while allocated` : ""}
                {item.reason && item.status === "downgraded" ? ` · ${item.reason}` : ""}
              </li>)}</ul>
            </section> : null}
            {activationReview.runtimeProfileOutcome && <section aria-label="Bot runtime profile results" style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 10, margin: "8px 0" }}>
              <strong>Runtime profile results</strong>
              <ul>{activationReview.runtimeProfileOutcome.applied.map(item => <li key={item.project_id}>
                <strong>{item.project_label}</strong> · {item.image_profile} / {item.size_profile} · {item.status === "applied" ? "applied" : "needs retry"}
                {item.error_code && <span role="status"> · {item.error_code}</span>}
                {item.status === "retry_required" && <Button type="button" variant="secondary" disabled={runtimeProfileRetryBusy !== null}
                  onClick={() => void retryTemplateRuntimeProfile(item.project_id)}>{runtimeProfileRetryBusy === item.project_id ? "Checking current profile…" : "Retry profile safely"}</Button>}
              </li>)}</ul>
              {activationReview.runtimeProfileOutcome.decisions.filter(item => item.status === "downgraded").map(item => <p key={`downgraded:${item.project_index}`} role="status">
                {item.project_id}: the default runtime was kept ({item.reason ?? "optional profile unavailable"}).
              </p>)}
            </section>}
            <strong>Template evaluation</strong>
            <p>{activationReview.preview.evaluation.passed}/{activationReview.preview.evaluation.total} checks passed · {activationReview.preview.evaluation.evidence} · issued {new Date(activationReview.preview.evaluation.issued_at).toLocaleDateString()}</p>
            <strong>Cost review · {activationReview.preview.cost_estimate.status === "partial" ? "partial" : "unavailable"}</strong>
            {activationReview.preview.cost_estimate.known_one_time_costs.length > 0 ? <ul>{activationReview.preview.cost_estimate.known_one_time_costs.map((cost, index) => <li key={`${cost.component}:${index}`}>
              Template license: {new Intl.NumberFormat(undefined, { style: "currency", currency: activationReview.preview.cost_estimate.currency }).format(cost.amount_cents / 100)}
              {cost.already_paid && cost.paid_at ? ` · recorded as paid ${new Date(cost.paid_at).toLocaleDateString()}` : cost.basis === "current_zero_price_listing" ? ` · current listing price as of ${new Date(activationReview.preview.cost_estimate.as_of).toLocaleDateString()}` : ""}
            </li>)}</ul> : <p>{activationReview.preview.cost_estimate.reason === "selected_listing_not_recorded" ? "This older Space has no saved Marketplace listing ID, so its template license price cannot be matched." : "No exact template license price is available for this installation."}</p>}
            <section style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 10, margin: "8px 0" }}>
              <strong>Expected monthly usage</strong>
              <p style={{ margin: "4px 0", color: "var(--text3)" }}>Enter planning assumptions. The projection refreshes automatically after you change them. Interactions are not billable units; one interaction can use multiple model or provider operations.</p>
              {activationReview.preview.expected_usage_defaults && <aside role="note" style={{ borderLeft: "3px solid var(--accent)", padding: "6px 10px", margin: "8px 0" }}>
                <strong>Template author’s planning assumptions</strong>
                <p style={{ margin: "4px 0" }}>{activationReview.preview.expected_usage_defaults.conversations_per_month.toLocaleString()} conversations/month × {activationReview.preview.expected_usage_defaults.interactions_per_conversation} interactions/conversation{activationReview.preview.expected_usage_defaults.managed_model_id ? ` · ${activationReview.preview.expected_usage_defaults.managed_model_id} × ${activationReview.preview.expected_usage_defaults.model_calls_per_interaction} model calls/interaction` : ""}. The host recalculates from current verified managed-model rates. This is not a price, access grant, or spending limit.</p>
                <Button variant="secondary" onClick={() => {
                  const defaults = activationReview.preview.expected_usage_defaults!;
                  setExpectedConversations(String(defaults.conversations_per_month));
                  setExpectedInteractions(String(defaults.interactions_per_conversation));
                  setExpectedManagedModelId(defaults.managed_model_id ?? "");
                  setExpectedModelCalls(defaults.model_calls_per_interaction === undefined ? "1" : String(defaults.model_calls_per_interaction));
                  setExpectedModelCreditBudget("");
                }}>Use these assumptions</Button>
              </aside>}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", gap: 8 }}>
                <label>Customer conversations per month<input aria-label="Expected conversations per month" type="number" min={1} max={1_000_000} step={1} value={expectedConversations} onChange={event => setExpectedConversations(event.target.value)} /></label>
                <label>Interactions per conversation<input aria-label="Expected interactions per conversation" type="number" min={1} max={500} step={1} value={expectedInteractions} onChange={event => setExpectedInteractions(event.target.value)} /></label>
                <label>Managed model for credit scenario<select aria-label="Managed model for credit scenario" value={expectedManagedModelId} onChange={event => setExpectedManagedModelId(event.target.value)}>
                  <option value="">No managed-model scenario</option>
                  {activationReview.preview.cost_estimate.available_managed_models.map(model => <option key={`${model.provider}:${model.service_id}:${model.model_id}:${model.region}`} value={model.model_id}>
                    {model.model_id} · {model.credits_per_operation.toLocaleString()} Naelao credits/operation
                  </option>)}
                  {expectedManagedModelId && !activationReview.preview.cost_estimate.available_managed_models.some(model => model.model_id === expectedManagedModelId)
                    && <option value={expectedManagedModelId}>{expectedManagedModelId} · no current verified rate</option>}
                </select></label>
                {expectedManagedModelId && <label>Model calls per interaction<input aria-label="Managed model calls per interaction" type="number" min={1} max={10} step={1} value={expectedModelCalls} onChange={event => setExpectedModelCalls(event.target.value)} /></label>}
                {expectedManagedModelId && <label>Monthly model credit planning budget<input aria-label="Monthly model credit planning budget" type="number" min={1} max={Number.MAX_SAFE_INTEGER} step={1} value={expectedModelCreditBudget} onChange={event => setExpectedModelCreditBudget(event.target.value)} /></label>}
              </div>
              {expectedManagedModelId && <p style={{ color: "var(--text3)" }}>This customer-entered budget is a planning assumption only. It is not saved and does not set or enforce a spending cap.</p>}
              {activationReview.preview.cost_estimate.managed_model_catalog_status === "unavailable"
                ? <p role="status">The current verified managed-model rate catalogue could not be loaded. No model credit scenario is available.</p>
                : activationReview.preview.cost_estimate.available_managed_models.length === 0
                  ? <p role="status">No current verified managed-model rates are available for this plan.</p> : null}
              <Button variant="secondary" onClick={() => void updateExpectedUsageEstimate()} disabled={updatingUsageEstimate}>{updatingUsageEstimate ? "Updating…" : "Refresh estimate"}</Button>
              {usageEstimateError && <p role="alert">{usageEstimateError}</p>}
              {activationReview.preview.cost_estimate.expected_monthly_usage && <p role="status">{activationReview.preview.cost_estimate.expected_monthly_usage.basis === "template_author_assumption" ? "Template author’s planning projection" : "Customer-entered projection"}: {activationReview.preview.cost_estimate.expected_monthly_usage.conversations.toLocaleString()} conversations × {activationReview.preview.cost_estimate.expected_monthly_usage.interactions_per_conversation} interactions = {activationReview.preview.cost_estimate.expected_monthly_usage.projected_interactions.toLocaleString()} interactions/month. Estimated cost remains unknown.</p>}
              {activationReview.preview.cost_estimate.managed_model_scenario && <p role="status">{activationReview.preview.cost_estimate.managed_model_scenario.status === "estimated"
                ? <>{activationReview.preview.cost_estimate.managed_model_scenario.basis === "template_author_operation_assumption" ? "Template author’s planning model scenario" : "Customer-entered model scenario"} for {activationReview.preview.cost_estimate.managed_model_scenario.model_id}: {activationReview.preview.cost_estimate.expected_monthly_usage?.conversations.toLocaleString()} conversations × {activationReview.preview.cost_estimate.expected_monthly_usage?.interactions_per_conversation} interactions × {activationReview.preview.cost_estimate.expected_monthly_usage?.model_calls_per_interaction} model calls = {activationReview.preview.cost_estimate.managed_model_scenario.operations_per_month.toLocaleString()} operations. At {activationReview.preview.cost_estimate.managed_model_scenario.credits_per_operation?.toLocaleString()} Naelao credits/operation (per-operation ceiling {activationReview.preview.cost_estimate.managed_model_scenario.max_credits_per_operation?.toLocaleString()}; up to {activationReview.preview.cost_estimate.managed_model_scenario.max_output_tokens} output tokens), that projects {activationReview.preview.cost_estimate.managed_model_scenario.projected_credits?.toLocaleString()} Naelao credits/month ({activationReview.preview.cost_estimate.managed_model_scenario.price_version}, valid through {new Date(activationReview.preview.cost_estimate.managed_model_scenario.rate_valid_until!).toLocaleDateString()}). {activationReview.preview.cost_estimate.managed_model_scenario.within_plan_operation_limit === false ? "This exceeds the verified monthly cap; Billing rejects operations after it is reached." : activationReview.preview.cost_estimate.managed_model_scenario.within_plan_operation_limit === true ? "Below the verified monthly cap, before existing usage; Billing checks it at each operation." : "No verified monthly operation cap is set."} Direct provider charges are excluded and not controlled by this cap; total cost remains unknown.</>
                : activationReview.preview.cost_estimate.managed_model_scenario.reason === "projection_out_of_range"
                  ? `The model rate is available for ${activationReview.preview.cost_estimate.managed_model_scenario.model_id}, but this volume is too large for a safe credit projection.`
                  : `No scenario rate is currently available for ${activationReview.preview.cost_estimate.managed_model_scenario.model_id}: ${activationReview.preview.cost_estimate.managed_model_scenario.reason}.`}</p>}
              {activationReview.preview.cost_estimate.managed_model_scenario?.customer_budget_comparison && <p role="status">Customer-entered budget: {activationReview.preview.cost_estimate.managed_model_scenario.customer_budget_comparison.credits_per_month.toLocaleString()} Naelao credits/month. {activationReview.preview.cost_estimate.managed_model_scenario.customer_budget_comparison.within_projected_credits === null
                ? "A current verified model projection is unavailable for comparison."
                : activationReview.preview.cost_estimate.managed_model_scenario.customer_budget_comparison.within_projected_credits
                  ? "The projection is within this planning amount."
                  : "The projection is above this planning amount."} This comparison is not persisted or enforced; the verified Billing operation cap remains a separate admission check.</p>}
            </section>
            <p>A total operating-cost estimate is not available. These costs are not estimated: {activationReview.preview.cost_estimate.not_estimated.join("; ")}.</p>
            <p>Any listed license amount is an already recorded payment or the current zero-price listing base; it is not a quote for future provider usage. Optional managed services still require their own current quote and owner confirmation.</p>
            {!activationReview.preview.ready && <><p role="alert">{activationReview.preview.blockers.join(", ")}</p><Button variant="secondary" disabled={refreshingPreview} onClick={() => void recheckTemplateActivation()}>{refreshingPreview ? "Checking…" : "Recheck dependencies"}</Button></>}
          </div>}
        </form>
      </Modal>

      <Modal open={knowledgeSetupProjects !== null} onClose={() => setKnowledgeSetupProjects(null)} title="Finish Bot Knowledge setup"
        footer={<Button variant="secondary" onClick={() => {
          const spaceId = knowledgeSetupProjects?.spaceId;
          setKnowledgeSetupProjects(null);
          if (spaceId) {
            setActiveSpace(spaceId, spaces.find(space => space.id === spaceId)?.name ?? null);
            window.location.assign(`/p/${product.slug}/spaces/${encodeURIComponent(spaceId)}?next=settings`);
          }
        }}>Continue to Space</Button>}>
        <p>The template is installed. Space-shared channel extensions receive no Bot Knowledge by default.</p>
        {knowledgeSetupProjects?.projectIds.length ? <>
          <p>For each Bot, add and index documents, publish a collection with an ID declared by the signed package, then explicitly grant that collection in the Bot&apos;s Space-shared channel access controls. Only current published collections can be granted.</p>
          <ul>
          {knowledgeSetupProjects.projectIds.map((projectId, index) => (
            <li key={projectId}>
              <Link href={botHref(product.slug, projectId, { setup: "knowledge" })} onClick={() => {
                const handoff = knowledgeSetupProjects;
                if (handoff) setActiveSpace(handoff.spaceId, spaces.find(space => space.id === handoff.spaceId)?.name ?? null);
              }}>
                Open Project {index + 1} to publish and grant Knowledge
              </Link>
            </li>
          ))}
          </ul>
        </> : <p role="status">Activation did not return a valid Bot ID, so there is no safe Bot link to open and no Knowledge grant was created. Continue to Space settings to review the installed template and open its Bots.</p>}
      </Modal>
      <Modal open={templateStatusSpace !== null} onClose={() => setTemplateStatusSpace(null)} title={`Template status · ${templateStatusSpace?.name ?? "Space"}`} width={760}
        footer={<Button variant="secondary" onClick={() => setTemplateStatusSpace(null)}>Close</Button>}>
        {templateStatusLoading ? <p role="status">Loading installation records…</p> : templateStatusRecords.length === 0
          ? <p>No Space Template installation records are available for this Space.</p>
          : <div style={{ display: "grid", gap: 12 }}>
            {templateStatusRecords.map(record => <section key={`${record.blueprint_id}:${record.created_at}`} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 12 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center" }}>
                <strong>{record.blueprint_id}</strong>
                <Badge color={record.status === "installed" ? "green" : record.status === "failed" ? "amber" : "blue"}>{record.status}</Badge>
              </div>
              <dl style={{ display: "grid", gridTemplateColumns: "minmax(130px,auto) minmax(0,1fr)", gap: "4px 12px", fontSize: 12, overflowWrap: "anywhere" }}>
                <dt>Artifact SHA-256</dt><dd style={{ margin: 0, fontFamily: "monospace" }}>{record.artifact_sha256}</dd>
                <dt>Marketplace listing</dt><dd style={{ margin: 0 }}>{record.listing_id ?? "Unknown for this legacy installation"}</dd>
                <dt>Setup schema / revision</dt><dd style={{ margin: 0 }}>{record.setup_schema_version ?? "Not recorded"} / {record.setup_revision}</dd>
                {record.extension_requirements_review && <><dt>Knowledge/action review</dt><dd style={{ margin: 0 }}>Reviewed by {record.extension_requirements_review.reviewed_by} on {new Date(record.extension_requirements_review.reviewed_at).toLocaleString()} · requirements SHA-256 {record.extension_requirements_review.requirements_sha256}</dd></>}
                <dt>Latest source check</dt><dd style={{ margin: 0 }}>
                  {record.source_update?.status === "current" ? "Installed source is current" :
                    record.source_update?.status === "update_available" ? "A newer signed listing is available for review" :
                      record.source_update?.status === "unknown_legacy" ? "Unknown for this legacy installation" : "Current source could not be verified"}
                  {record.source_update?.checked_at ? ` · checked ${new Date(record.source_update.checked_at).toLocaleString()}` : ""}
                </dd>
                {record.source_update?.status === "update_available" && <>
                  <dt>New source listing</dt><dd style={{ margin: 0 }}>{record.source_update.source_listing_id ?? "Unavailable"}</dd>
                  {record.source_update.source_artifact_sha256 && <><dt>New source SHA-256</dt><dd style={{ margin: 0, fontFamily: "monospace" }}>{record.source_update.source_artifact_sha256}</dd></>}
                  {record.source_update.terms_changed && <><dt>Listing terms</dt><dd style={{ margin: 0 }}>Price or license terms changed; review before any update.</dd></>}
                  {record.source_update.setup_schema_changed && <><dt>Setup fields</dt><dd style={{ margin: 0 }}>Setup schema changed; a reviewed migration is required.</dd></>}
                  {record.source_update.added_required_extensions.length > 0 && <><dt>New dependencies</dt><dd style={{ margin: 0 }}>{record.source_update.added_required_extensions.join(", ")}</dd></>}
                  {record.source_update.removed_required_extensions.length > 0 && <><dt>Removed dependencies</dt><dd style={{ margin: 0 }}>{record.source_update.removed_required_extensions.join(", ")}</dd></>}
                  {record.source_update.changed_required_extension_versions.length > 0 && <><dt>Dependency versions</dt><dd style={{ margin: 0 }}>{record.source_update.changed_required_extension_versions.map(change => `${change.extension_id}: ${change.installed_version ?? "unpinned"} → ${change.source_version ?? "unpinned"}`).join("; ")}</dd></>}
                  {record.source_update.setup_migration_available && <><dt>Setup migration</dt><dd style={{ margin: 0 }}>A signed migration matches this exact installed artifact and setup schema. It changes setup values only; price, permissions, dependencies, bot code and provider resources are unchanged.</dd></>}
                </>}
                {record.source_update?.setup_migration_available && templateStatusSpace && (() => {
                  const key = templateUpdateKey(templateStatusSpace.id, record.blueprint_id);
                  const preview = templateSetupUpdatePreviews[key];
                  const values = templateSetupUpdateValues[key] ?? preview?.values ?? {};
                  const missing = preview?.setup_schema_groups.flatMap(group => group.fields.flatMap(field =>
                    field.required && isBlueprintSetupFieldVisible(group.fields, field, values[group.project_id] ?? {})
                      && values[group.project_id]?.[field.id] === undefined ? [field.id] : [])) ?? [];
                  return <div style={{ marginTop: 10, padding: 10, border: "1px solid var(--border)", borderRadius: 8 }}>
                    {!preview ? <Button variant="secondary" onClick={() => void previewTemplateSetupUpdate(record)} disabled={templateSetupUpdateBusy === key}>
                      {templateSetupUpdateBusy === key ? "Checking migration…" : "Review setup migration"}
                    </Button> : <>
                      <strong>Review setup fields · {preview.installed_listing_id} → {preview.source_listing_id}</strong>
                      <p style={{ margin: "4px 0 8px", color: "var(--text3)" }}>The preview is read-only. Existing values are retained or moved by the signed migration. Fill any new required fields, then choose Apply to update this installation's setup schema and provenance. No bot code or provider resources change, and automatic rollback is not available.</p>
                      <strong>Signed migration actions</strong>
                      {preview.setup_migration_operations.length ? <ul>{preview.setup_migration_operations.map((operation, index) => <li key={`${operation.kind}:${index}`}>
                        {operation.kind === "rename" ? `Move ${operation.fromProjectId}.${operation.fromFieldId} to ${operation.toProjectId}.${operation.toFieldId}` :
                          operation.kind === "drop" ? `Discard saved value ${operation.projectId}.${operation.fieldId}` : `Set a default for ${operation.projectId}.${operation.fieldId}`}
                      </li>)}</ul> : <p>Fields with matching bot and field IDs retain their saved values. No explicit field migration actions.</p>}
                      {preview.setup_schema_groups.map(group => <fieldset key={group.project_id} style={{ border: 0, padding: 0, margin: "10px 0" }}>
                        <legend style={{ fontWeight: 600 }}>{group.project_name}</legend>
                        {group.fields.filter(field => isBlueprintSetupFieldVisible(group.fields, field, values[group.project_id] ?? {})).map(field => <TemplateSetupInput
                          key={`${group.project_id}:${field.id}`} projectId={group.project_id} field={field} value={values[group.project_id]?.[field.id]}
                          onChange={value => {
                            setTemplateSetupUpdateValues(current => {
                              const next = { ...current }, projectValues = { ...(next[key]?.[group.project_id] ?? preview.values[group.project_id] ?? {}) };
                              if (value === undefined) delete projectValues[field.id]; else projectValues[field.id] = value;
                              for (const candidate of group.fields) if (!isBlueprintSetupFieldVisible(group.fields, candidate, projectValues)) delete projectValues[candidate.id];
                              next[key] = { ...(next[key] ?? preview.values), [group.project_id]: projectValues };
                              return next;
                            });
                            setTemplateSetupUpdateClearedFields(current => {
                              const existing = current[key] ?? [];
                              const has = existing.some(item => item.project_id === group.project_id && item.field_id === field.id);
                              const nextFields = value === undefined
                                ? has ? existing : [...existing, { project_id: group.project_id, field_id: field.id }]
                                : existing.filter(item => item.project_id !== group.project_id || item.field_id !== field.id);
                              return { ...current, [key]: nextFields };
                            });
                          }} />)}
                      </fieldset>)}
                      {missing.length > 0 && <p role="alert">Required setup fields need values: {missing.join(", ")}</p>}
                      {preview.setup_migration_operations.some(operation => operation.kind === "drop") && <label style={{ display: "flex", gap: 8, alignItems: "flex-start", margin: "8px 0" }}>
                        <input type="checkbox" checked={templateSetupUpdateDataLossConfirmed[key] === true} onChange={event => setTemplateSetupUpdateDataLossConfirmed(current => ({ ...current, [key]: event.target.checked }))} />
                        <span>I reviewed the signed migration and approve removing the listed saved values. This setup-only update has no automatic rollback.</span>
                      </label>}
                      <Button onClick={() => void confirmTemplateSetupUpdate(record)} disabled={templateSetupUpdateBusy === key || missing.length > 0
                        || (preview.setup_migration_operations.some(operation => operation.kind === "drop") && templateSetupUpdateDataLossConfirmed[key] !== true)}>
                        {templateSetupUpdateBusy === key ? "Applying…" : "Apply setup update"}
                      </Button>
                      <Button variant="secondary" onClick={() => {
                        setTemplateSetupUpdatePreviews(current => { const next = { ...current }; delete next[key]; return next; });
                        setTemplateSetupUpdateValues(current => { const next = { ...current }; delete next[key]; return next; });
                        setTemplateSetupUpdateClearedFields(current => { const next = { ...current }; delete next[key]; return next; });
                        setTemplateSetupUpdateDataLossConfirmed(current => { const next = { ...current }; delete next[key]; return next; });
                      }}>Close review</Button>
                    </>}
                  </div>;
                })()}
                <dt>Required extensions</dt><dd style={{ margin: 0 }}>{record.required_extension_ids.length ? record.required_extension_ids.join(", ") : "None recorded"}</dd>
                <dt>Generated bots</dt><dd style={{ margin: 0 }}>
                  {safeTemplateProjectIds(record.project_ids).length ? <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {safeTemplateProjectIds(record.project_ids).map((projectId, index) => (
                      <li key={projectId}>
                        <Link href={botHref(product.slug, projectId)} onClick={() => {
                          const space = templateStatusSpace;
                          if (space) setActiveSpace(space.id, space.name);
                        }}>Open generated Project {index + 1}</Link>
                        <span style={{ marginLeft: 6, color: "var(--text3)", fontFamily: "monospace" }}>{projectId}</span>
                        {(() => {
                          const cleanupKey = templateProjectCleanupKey(record, projectId);
                          const cleanup = templateProjectCleanup[cleanupKey];
                          if (!cleanup) return <div style={{ marginTop: 6 }}>
                            <Button variant="secondary" onClick={() => reviewTemplateGeneratedProjectCleanup(record, projectId)}>
                              Review archive and workspace cleanup
                            </Button>
                          </div>;
                          if (cleanup.phase === "review") return <aside style={{ marginTop: 8, padding: 10, border: "1px solid var(--border)", borderRadius: 8 }} aria-label={`Review cleanup for generated Bot ${projectId}`}>
                            <strong>Archive this generated Bot and clean its workspace?</strong>
                            <p style={{ margin: "6px 0", color: "var(--text3)" }}>
                              This archives Project <code>{projectId}</code> and starts bounded, retryable cleanup of supported project workspace data, runtime state, private-state backups, and project-scoped provider artifacts. Unsupported opaque provider snapshots may be retained for review.
                            </p>
                            <p style={{ margin: "6px 0", color: "var(--text3)" }}>
                              This does not uninstall Space-shared extensions, delete tenant provider connections, cancel licenses, or stop external charges. Review those separately with their owner or payer.
                            </p>
                            <label style={{ display: "flex", gap: 8, alignItems: "flex-start", margin: "8px 0" }}>
                              <input type="checkbox" checked={cleanup.confirmed} onChange={event => setTemplateProjectCleanup(current => ({
                                ...current,
                                [cleanupKey]: { ...cleanup, confirmed: event.target.checked },
                              }))} />
                              <span>I understand that this will archive this Bot and begin destructive workspace cleanup.</span>
                            </label>
                            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                              <Button disabled={!cleanup.confirmed || !creds} onClick={() => void runTemplateGeneratedProjectCleanup(record, projectId)}>Archive and clean workspace</Button>
                              <Button variant="secondary" onClick={() => setTemplateProjectCleanup(current => {
                                const next = { ...current }; delete next[cleanupKey]; return next;
                              })}>Cancel</Button>
                            </div>
                          </aside>;
                          if (cleanup.phase === "running") return <p role="status" style={{ margin: "6px 0", color: "var(--text3)" }}>Bot archived; processing a bounded workspace cleanup page…</p>;
                          if (cleanup.phase === "partial") return <div role="status" style={{ marginTop: 8 }}>
                            <p style={{ margin: "4px 0", color: "var(--text3)" }}>Project is archived. {cleanup.serverStatus
                              ? `${cleanup.serverStatus.cleanupPage} cleanup page(s) are recorded; more remain in the durable server cursor.`
                              : "More bounded workspace cleanup pages remain."}</p>
                            <Button disabled={!creds} onClick={() => void runTemplateGeneratedProjectCleanup(record, projectId)}>Continue cleanup</Button>
                          </div>;
                          if (cleanup.phase === "retry") return <div role="alert" style={{ marginTop: 8 }}>
                            <p style={{ margin: "4px 0", color: "var(--text3)" }}>{cleanup.serverStatus
                              ? `Bot is archived; server cleanup is ${cleanup.serverStatus.status} at ${cleanup.serverStatus.phase} after ${cleanup.serverStatus.cleanupPage} page(s). Retry resumes from its durable cursor.`
                              : `Cleanup did not return a final result: ${cleanup.error ?? "retry required"}. The server keeps a durable cursor; retry is safe.`}</p>
                            <Button disabled={!creds} onClick={() => void runTemplateGeneratedProjectCleanup(record, projectId)}>Retry cleanup</Button>
                          </div>;
                          const providerDeletion = cleanup.serverStatus?.providerDeletion ?? cleanup.result?.providerDeletion;
                          return <div role="status" style={{ marginTop: 8, color: "var(--text3)" }}>
                            Supported workspace cleanup is complete{cleanup.serverStatus?.completedAt ? ` (${new Date(cleanup.serverStatus.completedAt).toLocaleString()})` : ""}. Provider cleanup: {providerDeletion
                              ? `${"total" in providerDeletion ? `${providerDeletion.deleted} deleted, ${providerDeletion.total} total` : `${providerDeletion.queued} queued`}, ${providerDeletion.pending} pending, ${providerDeletion.unresolved} unresolved or retained.`
                              : "no provider cleanup summary was returned."} Tenant connections, shared extensions, licenses, and external charges were not cancelled.
                          </div>;
                        })()}
                      </li>
                    ))}
                  </ul> : "None recorded"}
                </dd>
                <dt>Created</dt><dd style={{ margin: 0 }}>{new Date(record.created_at).toLocaleString()}</dd>
                <dt>Updated</dt><dd style={{ margin: 0 }}>{new Date(record.updated_at).toLocaleString()}</dd>
                {record.lifecycle_events.length > 0 && <><dt>Setup link history</dt><dd style={{ margin: 0 }}>{record.lifecycle_events.slice(0, 5).map(event =>
                  `${event.action} by ${event.actor_id} · ${new Date(event.created_at).toLocaleString()}`).join("; ")}</dd></>}
                {record.error_code && <><dt>Failure code</dt><dd style={{ margin: 0 }}>{record.error_code}</dd></>}
              </dl>
              {record.status === "installed" && templateStatusSpace && <aside style={{ marginTop: 10, padding: 10, border: "1px solid var(--border)", borderRadius: 8 }} aria-label="Template setup lifecycle">
                <strong>Template setup lifecycle</strong>
                <p style={{ margin: "4px 0 8px", color: "var(--text3)" }}>
                  {record.lifecycle_state === "detached"
                    ? `The setup link was detached${record.detached_by ? ` by ${record.detached_by}` : ""}${record.detached_at ? ` on ${new Date(record.detached_at).toLocaleString()}` : ""}. Saved setup values, Bots, extensions, Knowledge grants, provider resources, licenses, and charges were left as they were.`
                    : "Detaching removes this Space Template setup link and its pending setup draft. Saved setup values, generated Bots, extensions, Bot Knowledge grants, provider resources, licenses, and charges are preserved and are not changed here."}
                </p>
                <Link href={`/p/${encodeURIComponent(product.slug)}/discover`} onClick={() => setActiveSpace(templateStatusSpace.id, templateStatusSpace.name)}>
                  Review extensions in this Space
                </Link>
                {(() => {
                  const key = templateUpdateKey(templateStatusSpace.id, record.blueprint_id), preview = templateLifecyclePreviews[key];
                  const operation = record.lifecycle_state === "detached" ? "reattach" : "detach";
                  return <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
                    {!preview ? <Button variant="secondary" disabled={templateLifecycleBusy === key}
                      onClick={() => void previewTemplateInstallationLifecycle(record, operation)}>
                      {templateLifecycleBusy === key ? "Loading lifecycle preview…" : operation === "detach" ? "Review template setup detachment" : "Review template setup reattachment"}
                    </Button> : <div style={{ borderTop: "1px solid var(--border)", paddingTop: 8 }}>
                      <strong>{preview.operation === "detach" ? "Detachment preview" : "Reattachment preview"}</strong>
                      <p style={{ margin: "4px 0 8px", color: "var(--text3)" }}>
                        {preview.operation === "detach"
                          ? "This only detaches setup management and deletes a pending setup draft. Saved setup values remain. It does not delete Bots or uninstall extensions, revoke their grants, cancel provider resources, or stop external recurring charges."
                          : "This reconnects setup management for this recorded installation. It does not recreate Bots, reinstall extensions, restore deleted drafts, or change provider or billing state."}
                      </p>
                      <dl style={{ display: "grid", gridTemplateColumns: "minmax(130px,auto) minmax(0,1fr)", gap: "4px 12px", fontSize: 12 }}>
                        <dt>Generated Bots</dt><dd style={{ margin: 0 }}>{preview.generated_project_ids.length ? preview.generated_project_ids.join(", ") : "None recorded"}</dd>
                        <dt>Required extensions</dt><dd style={{ margin: 0 }}>{preview.required_extension_ids.length ? preview.required_extension_ids.join(", ") : "None recorded"}</dd>
                        <dt>Separate provider billing</dt><dd style={{ margin: 0 }}>Not queried or changed; check each provider connection and license.</dd>
                      </dl>
                      <label style={{ display: "flex", gap: 8, alignItems: "flex-start", margin: "8px 0" }}>
                        <input type="checkbox" checked={templateLifecycleConfirmed[key] === true}
                          onChange={event => setTemplateLifecycleConfirmed(current => ({ ...current, [key]: event.target.checked }))} />
                        <span>{preview.operation === "detach"
                          ? "I approve detaching this template setup link, deleting any pending setup draft, and preserving saved setup values, Bots, extensions, grants, and external provider or billing state."
                          : "I approve reattaching setup management only; no Bots, extensions, or provider resources will be created."}</span>
                      </label>
                      <Button onClick={() => void confirmTemplateInstallationLifecycle(record)} disabled={templateLifecycleBusy === key || templateLifecycleConfirmed[key] !== true}>
                        {templateLifecycleBusy === key ? "Saving…" : preview.operation === "detach" ? "Detach template setup" : "Reattach template setup"}
                      </Button>
                      <Button variant="secondary" onClick={() => {
                        setTemplateLifecyclePreviews(current => { const next = { ...current }; delete next[key]; return next; });
                        setTemplateLifecycleConfirmed(current => { const next = { ...current }; delete next[key]; return next; });
                      }}>Close preview</Button>
                    </div>}
                  </div>;
                })()}
              </aside>}
            </section>)}
            <p style={{ color: "var(--text3)", fontSize: 12, margin: 0 }}>Each view checks the newest published, signed listing for this publisher and blueprint. A newer listing needs a separate review of its license, price, permissions and setup migration. Detach only removes the setup-management link; it does not uninstall generated resources or stop their external charges.</p>
          </div>}
      </Modal>
      <Toast toast={toast} />
      </div>
    </div>
  );
}

const BADGE_TONE: Record<string, string> = { green: "lpa-tag-good", amber: "lpa-tag-warn", red: "lpa-tag-bad", purple: "lpa-tag-ink", blue: "" };

function Badge({ color, children }: { color?: string; children: React.ReactNode }) {
  return <span className={`lpa-tag ${color ? BADGE_TONE[color] ?? "" : ""}`}>{children}</span>;
}

function Button({ children, size: _size, variant, className, type, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { size?: "sm" | "md"; variant?: "primary" | "secondary" | "ghost" | "danger" }) {
  return (
    <button type={type ?? "button"} className={`lpa-btn lpa-btn-sm${!variant || variant === "primary" ? " lpa-btn-dark" : ""}${variant === "danger" ? " lpa-btn-danger" : ""}${className ? ` ${className}` : ""}`} {...rest}>
      {children}
    </button>
  );
}

function FormInput({ className, ...rest }: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input className={`lpa-input${className ? ` ${className}` : ""}`} {...rest} />;
}

function FormSelect({ className, children, ...rest }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={`lpa-select${className ? ` ${className}` : ""}`} {...rest}>{children}</select>;
}
