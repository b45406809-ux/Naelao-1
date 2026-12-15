"use client";

/**
 * Connecting a channel.
 *
 * This used to ask a Space owner to build a provider app: open a developer console, create an
 * app, find a signing secret, paste it here, then copy a webhook URL back into the provider. Every
 * one of those steps is somewhere a non-technical owner stops, and none of it was work they should
 * ever have been doing — it existed only because the platform had no app of its own.
 *
 * So the default is now a link and a QR of it. Naelao has one app per channel; the owner taps or
 * scans, and their workspace is connected. The advanced path remains available for a custom
 * provider app or a workspace where the Naelao app is not installed.
 */

import * as React from "react";
import { QrCode } from "@naelao/ui";
import { ALLOWED_MODELS } from "@naelao/billing-core";
import { ExtensionSettingsForm } from "@/components/ExtensionSettingsForm";
import { ExtensionAgentMaintenanceDelegation } from "@/components/ExtensionAgentMaintenanceDelegation";
import { WhatsAppMemberAccessPanel } from "@/components/WhatsAppMemberAccessPanel";
import { MicroAppStorageStatus, projectGadgetStorageApps } from "@/components/MicroAppStorageStatus";
import { extensionResourceCostDisclosure, previewExtensionResourceRequirements } from "@/lib/extension-resource-preview";
import { previewExtensionPublisherProvenance } from "@/lib/extension-publisher-provenance";
import { projectInstalledExtensionReleaseProvenance } from "@/lib/extension-release-provenance";
import { projectExtensionRollbackReview } from "@/lib/extension-rollback-review";
import { projectExtensionSetupStatusLabel, type ChannelExtensionInstallation, type ChannelExtensionInboxEvent, type ChannelExtensionInboxNote, type ChannelExtensionReplayResult, type ChannelLink, type ChannelMediaCapabilities, type ChannelPairing, type ContainerInstallation, type CustomerChannelSimulationResult, type ExtensionProviderConnection, type ExtensionProviderRevocationOutcome, type ExtensionPublisherKey, type ExtensionPublisherRevocationReceipt, type ExtensionRelease, type ProjectExtensionResourceGrantSnapshot, type ProjectExtensionResourceRequirement, type ProjectExtensionResourceUsageSnapshot, type ProjectExtensionUpdateReview, type RuntimeCatalogueEntry, type SessionCredentials, hasReviewableProjectExtensionResources, projectExtensionCapStatusLabel, approveProjectExtensionResourceGrant, callProjectExtensionSettingsAudit, getProjectExtensionResourceGrants, getProjectExtensionResourceUsage, getProjectExtensionUpdateReceipt, recoverStagedProjectExtensionUpdate, revokeProjectExtensionResourceGrant, setProjectExtensionResourceBudget, updateAssistantChannel, simulateAssistantChannelExtension, replayChannelExtensionEvent, pairAssistantChannel, getChannelMediaCapabilities, listChannelExtensionInstallations, listChannelExtensionInbox, assignChannelExtensionInboxEvent, takeOverChannelExtensionInboxEvent, deleteChannelExtensionConversation, replyToChannelExtensionEvent, exportChannelExtensionConversation, listProjectExtensionReleases, reviewProjectExtensionUpdate, rollbackProjectExtension, installProjectChannelExtension, installProjectCanvasExtension, getChannelExtensionSessionSummary, clearChannelExtensionSessionState, removeChannelExtension, listExtensionProviderRevocations, retryExtensionProviderRevocation, listContainerInstallations, setProjectExtensionEnabled, listExtensionPublisherKeys, getExtensionPublisherRevocation, registerExtensionPublisherKey, revokeExtensionPublisherKey, getExtensionProviderConnection, startExtensionSlackOAuth, disconnectExtensionProvider, listSpaceMembers, listChannelExtensionInboxNotes, addChannelExtensionInboxNote, listExtensionSlackRoutes, saveExtensionSlackRoutes, connectExtensionTelegram, connectExtensionWhatsApp, getChannelExtensionInboxSla, setChannelExtensionInboxSla, listRuntimeCatalogue, installRuntime } from "@/lib/api";
import { modelLabel } from "@/components/ModelSelector";

type ChannelId = "telegram" | "slack" | "discord" | "whatsapp" | "email";

function ExtensionResourceGrantReview({ spaceId, projectId, instanceId, requirements, session }: {
  spaceId: string; projectId: string; instanceId: string; requirements: ProjectExtensionResourceRequirement[]; session: SessionCredentials;
}) {
  const [snapshot, setSnapshot] = React.useState<ProjectExtensionResourceGrantSnapshot | null>(null);
  const [usage, setUsage] = React.useState<ProjectExtensionResourceUsageSnapshot | null>(null);
  const [usageError, setUsageError] = React.useState<string | null>(null);
  const [operations, setOperations] = React.useState<Record<string, string[]>>({});
  const [tables, setTables] = React.useState<Record<string, string[]>>({});
  const [maxRunCredits, setMaxRunCredits] = React.useState("");
  const [monthlyCredits, setMonthlyCredits] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [busyRequirement, setBusyRequirement] = React.useState<string | null>(null);
  const [budgetBusy, setBudgetBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const refresh = React.useCallback(async () => {
    const current = await getProjectExtensionResourceGrants(spaceId, projectId, instanceId, session);
    setSnapshot(current);
    setOperations(previous => Object.fromEntries(current.requirements.map(requirement => [requirement.requirement_id,
      previous[requirement.requirement_id] ?? current.grants.find(grant => grant.requirement_id === requirement.requirement_id && grant.status === "approved")?.operations ?? []])));
    setTables(previous => Object.fromEntries(current.requirements.map(requirement => [requirement.requirement_id,
      previous[requirement.requirement_id] ?? current.grants.find(grant => grant.requirement_id === requirement.requirement_id && grant.status === "approved")?.tables ?? []])));
    if (current.budget) {
      setMaxRunCredits(String(current.budget.max_run_credits));
      setMonthlyCredits(String(current.budget.monthly_credits));
    } else {
      setMaxRunCredits("");
      setMonthlyCredits("");
    }
  }, [spaceId, projectId, instanceId, session]);
  const loadUsage = React.useCallback(
    () => getProjectExtensionResourceUsage(spaceId, projectId, instanceId, session),
    [spaceId, projectId, instanceId, session],
  );
  React.useEffect(() => {
    let live = true;
    void refresh().catch(err => { if (live) setError(err instanceof Error ? err.message : "Resource grant review is unavailable."); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [refresh]);
  React.useEffect(() => {
    let live = true;
    void loadUsage()
      .then(value => { if (live) { setUsage(value); setUsageError(null); } })
      .catch(err => { if (live) { setUsage(null); setUsageError(err instanceof Error ? err.message : "Resource activity is unavailable."); } });
    return () => { live = false; };
  }, [loadUsage]);
  const toggle = (current: string[], value: string, checked: boolean) => checked ? [...current, value] : current.filter(item => item !== value);
  async function saveBudget() {
    if (!snapshot) return;
    const maxRun = Number(maxRunCredits), monthly = Number(monthlyCredits);
    if (!Number.isSafeInteger(maxRun) || maxRun < 1 || !Number.isSafeInteger(monthly) || monthly < maxRun) {
      setError("Set a positive per-run credit cap and a monthly cap at least as large.");
      return;
    }
    setBudgetBusy(true); setError(null);
    try {
      await setProjectExtensionResourceBudget(spaceId, projectId, instanceId, session, {
        expected_revision: snapshot.budget?.revision ?? 0, max_run_credits: maxRun, monthly_credits: monthly,
      });
      await refresh();
      try { setUsage(await loadUsage()); setUsageError(null); }
      catch (usageErr) {
        setUsage(null);
        setUsageError(usageErr instanceof Error ? usageErr.message : "Resource activity is unavailable.");
      }
    } catch (err) { setError(err instanceof Error ? err.message : "Could not save the installation budget."); }
    finally { setBudgetBusy(false); }
  }
  async function approve(requirementId: string) {
    if (!snapshot) return;
    const current = snapshot.grants.find(grant => grant.requirement_id === requirementId);
    setBusyRequirement(requirementId); setError(null);
    try {
      await approveProjectExtensionResourceGrant(spaceId, projectId, instanceId, session, { requirement_id: requirementId,
        expected_revision: current?.revision ?? 0, operations: operations[requirementId] ?? [], tables: tables[requirementId] ?? [] });
      await refresh();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not save the resource grant."); }
    finally { setBusyRequirement(null); }
  }
  async function revoke(requirementId: string) {
    if (!snapshot) return;
    const current = snapshot.grants.find(grant => grant.requirement_id === requirementId && grant.status === "approved");
    if (!current) return;
    setBusyRequirement(requirementId); setError(null);
    try {
      await revokeProjectExtensionResourceGrant(spaceId, projectId, instanceId, session, { requirement_id: requirementId, expected_revision: current.revision });
      await refresh();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not revoke the resource grant."); }
    finally { setBusyRequirement(null); }
  }
  if (loading) return <div style={{ color: "var(--text3)", fontSize: 11 }}>Loading owner-reviewed resource requests…</div>;
  if (!snapshot) return <div role="alert" style={{ color: "var(--danger, #d33)", fontSize: 11 }}>{error ?? "Resource grant status is unavailable."}</div>;
  const creditUsage = usage?.credit_usage;
  return <div style={{ marginTop: 8, padding: 8, border: "1px solid var(--border)", borderRadius: 7 }}>
    <strong style={{ fontSize: 11.5 }}>Resource access review</strong>
    <p style={{ margin: "4px 0 8px", color: "var(--text3)", fontSize: 10.5 }}>
      Approval records selected operations for this signed release and install generation. Structured-data approvals also name exact tables. It does not activate this staged extension; resource capabilities remain unavailable until their host adapters pass acceptance.
    </p>
    <div style={{ color: "var(--text3)", fontSize: 10.5, margin: "5px 0" }}>
      Stored host objects · {snapshot.object_usage.object_count} · {snapshot.object_usage.bytes} bytes. This is recorded storage, not a provider price.
    </div>
    <div style={{ borderTop: "1px solid var(--border)", paddingTop: 7, marginTop: 7 }}>
      <strong>Installation spend budget</strong>
      <p style={{ margin: "4px 0 8px", color: "var(--text3)", fontSize: 10.5 }}>
        One credit equals one US cent. Billing enforces both caps across this installation. Byte/storage usage is measured but has no approved price yet.
      </p>
      {snapshot.budget && <div style={{ color: "var(--text3)", fontSize: 10.5, marginBottom: 6 }}>
        Current approval · {snapshot.budget.max_run_credits} credits per run · {snapshot.budget.monthly_credits} credits per month · revision {snapshot.budget.revision}
      </div>}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 8 }}>
        <label>Maximum credits per workflow run<input aria-label="Maximum credits per workflow run" type="number" min="1" max="10000000" step="1"
          value={maxRunCredits} onChange={event => setMaxRunCredits(event.target.value)} disabled={budgetBusy}
          style={{ display: "block", width: "100%" }} /></label>
        <label>Maximum credits per month<input aria-label="Maximum credits per month" type="number" min="1" max="10000000" step="1"
          value={monthlyCredits} onChange={event => setMonthlyCredits(event.target.value)} disabled={budgetBusy}
          style={{ display: "block", width: "100%" }} /></label>
      </div>
      <button type="button" className="btn-ghost" disabled={budgetBusy || !maxRunCredits || !monthlyCredits} onClick={() => void saveBudget()} style={{ marginTop: 7 }}>
        {budgetBusy ? "Saving budget…" : snapshot.budget ? "Update installation budget" : "Approve installation budget"}
      </button>
    </div>
    <div style={{ borderTop: "1px solid var(--border)", paddingTop: 7, marginTop: 7 }}>
      <strong>Current month credit usage</strong>
      <p style={{ margin: "4px 0 6px", color: "var(--text3)", fontSize: 10.5 }}>
        UTC calendar month. Settled credits and active reservations use the same admission window as Billing. Resource unit estimates are informational and charge nothing here; byte totals measure request and response payloads, not current storage.
      </p>
      {usageError ? <div role="status" style={{ color: "var(--text3)" }}>Resource usage unavailable.</div>
        : creditUsage ? <div style={{ color: "var(--text3)", fontSize: 10.5 }}>
          Since {creditUsage.window_start} UTC · {creditUsage.settled_credits.toLocaleString()} settled · {creditUsage.held_credits.toLocaleString()} held
          {creditUsage.monthly_cap === null ? " · no approved monthly cap"
            : ` · ${creditUsage.monthly_cap.toLocaleString()} monthly cap · ${creditUsage.remaining_credits!.toLocaleString()} remaining · budget revision ${creditUsage.budget_revision}`}
          <div style={{ marginTop: 4 }}>
            Resource units · {usage!.resource_units.invocations.toLocaleString()} invocations · {usage!.resource_units.job_units.toLocaleString()} job units · {usage!.resource_units.request_response_bytes.toLocaleString()} request/response bytes
          </div>
          <div style={{ marginTop: 4 }} data-testid="cap-status">
            Cap status · {projectExtensionCapStatusLabel(usage!.cap_status)}
          </div>
          <div style={{ marginTop: 4 }} data-testid="unit-estimate">
            Estimated unit credits · {usage!.estimated_unit_credits.credits.toLocaleString()} credits (estimate only, not charged here; price version {usage!.estimated_unit_credits.price_version})
          </div>
        </div> : <div role="status" style={{ color: "var(--text3)" }}>Loading resource usage…</div>}
    </div>
    <div style={{ borderTop: "1px solid var(--border)", paddingTop: 7, marginTop: 7 }}>
      <strong>Signed package dependencies</strong>
      <p style={{ margin: "4px 0 6px", color: "var(--text3)", fontSize: 10.5 }}>
        These are extension package pins declared by this signed release. They do not list external provider services or imply additional access.
      </p>
      {usageError ? <div role="status" style={{ color: "var(--text3)" }}>Dependency status unavailable.</div>
        : usage ? usage.dependency_inventory.resolved
          ? usage.dependency_inventory.declared.length === 0 ? <div style={{ color: "var(--text3)" }}>No package dependencies declared.</div>
            : <ul style={{ margin: 0, paddingLeft: 18, color: "var(--text3)" }}>{usage.dependency_inventory.declared.map(dependency => {
              const active = usage.dependency_inventory.active.some(item => item.extensionId === dependency.extensionId
                && item.version === dependency.version && item.manifestSha256 === dependency.manifestSha256);
              return <li key={`${dependency.extensionId}@${dependency.version}`}>{dependency.extensionId}@{dependency.version} · {active ? "active signed pin resolved" : "declared pin not resolved"}</li>;
            })}</ul>
          : <div role="status" style={{ color: "var(--warning, #8a5a00)" }}>One or more declared package dependencies do not resolve to the current active signed installations.</div>
        : <div role="status" style={{ color: "var(--text3)" }}>Loading dependency status…</div>}
    </div>
    <div style={{ borderTop: "1px solid var(--border)", paddingTop: 7, marginTop: 7 }}>
      <strong>Declared provider connections</strong>
      <p style={{ margin: "4px 0 6px", color: "var(--text3)", fontSize: 10.5 }}>
        Configuration status only. This does not prove provider availability, authorization at use time, or successful live operation.
      </p>
      {usageError ? <div role="status" style={{ color: "var(--text3)" }}>Provider connection status unavailable.</div>
        : usage ? usage.provider_dependencies.declared.length === 0 ? <div style={{ color: "var(--text3)" }}>No provider connections declared.</div>
          : <ul style={{ margin: 0, paddingLeft: 18, color: "var(--text3)" }}>{usage.provider_dependencies.declared.map(dependency => {
            const configured = usage.provider_dependencies.configured.find(item => item.connection_id === dependency.connection_id
              && item.provider === dependency.provider);
            return <li key={dependency.connection_id}>{dependency.provider} · {dependency.purpose} · {configured?.status ?? "not configured"}
              {dependency.required ? " · required" : " · optional"}</li>;
          })}</ul>
        : <div role="status" style={{ color: "var(--text3)" }}>Loading provider connection status…</div>}
    </div>
    <div style={{ borderTop: "1px solid var(--border)", paddingTop: 7, marginTop: 7 }}>
      <strong>Provider setup and cleanup receipts</strong>
      <p style={{ margin: "4px 0 6px", color: "var(--text3)", fontSize: 10.5 }}>
        Durable host receipts for this exact installation. Pending cleanup means provider-side removal may need follow-up; no retry is started here.
      </p>
      {usageError ? <div role="status" style={{ color: "var(--text3)" }}>Provider lifecycle receipts unavailable.</div>
        : usage ? usage.provider_cleanup.length === 0 ? <div style={{ color: "var(--text3)" }}>No provider lifecycle receipts.</div>
          : <ul style={{ margin: 0, paddingLeft: 18, color: "var(--text3)" }}>{usage.provider_cleanup.map((receipt, index) =>
            <li key={`${receipt.provider}-${receipt.operation}-${receipt.updated_at}-${index}`}>{receipt.provider} · {receipt.operation} · {receipt.status}
              · {receipt.attempts} attempts · updated {new Date(receipt.updated_at).toLocaleString()}</li>)}</ul>
        : <div role="status" style={{ color: "var(--text3)" }}>Loading provider lifecycle receipts…</div>}
    </div>
    <div style={{ borderTop: "1px solid var(--border)", paddingTop: 7, marginTop: 7 }}>
      <strong>Recent host job receipts</strong>
      <p style={{ margin: "4px 0 6px", color: "var(--text3)", fontSize: 10.5 }}>Latest 50 operation leases and job receipts for this exact signed installation generation. Payloads and provider charges are not shown; payload bytes are recorded usage only, not a price. A released lease records access, not the operation's result.</p>
      {usageError && <div role="status" style={{ color: "var(--text3)" }}>Receipt activity unavailable.</div>}
      {!usageError && usage && usage.receipts.length === 0 && <div style={{ color: "var(--text3)" }}>No host job receipts for generation {usage.generation}.</div>}
      {!usageError && usage && usage.receipts.length > 0 && <ul style={{ margin: 0, paddingLeft: 18, color: "var(--text3)" }}>{usage.receipts.map(receipt =>
        <li key={receipt.job_id}>{receipt.requirement_id} · {receipt.status} · {receipt.dispatch_attempts} dispatch attempts · {receipt.payload_bytes} payload bytes · {new Date(receipt.created_at).toLocaleString()}</li>)}</ul>}
      {!usageError && usage && usage.operations.length > 0 && <ul style={{ margin: "6px 0 0", paddingLeft: 18, color: "var(--text3)" }}>{usage.operations.map(operation =>
        <li key={operation.lease_id}>{operation.requirement_id} · {operation.operation_id} {operation.table_name} · lease {operation.status} · grant revision {operation.grant_revision} · {new Date(operation.created_at).toLocaleString()}</li>)}</ul>}
    </div>
    {requirements.filter(requirement => requirement.kind === "structured_data" || requirement.kind === "objects" || requirement.kind === "jobs" || requirement.kind === "knowledge").map(requirement => {
      const grant = snapshot.grants.find(item => item.requirement_id === requirement.id);
      const blocked = snapshot.installation.status === "active";
      const requiresTables = requirement.kind === "structured_data";
      const requestedTables = requirement.binding && "tables" in requirement.binding ? requirement.binding.tables : [];
      const requestedWorkflows = requirement.binding && "workflowIds" in requirement.binding ? requirement.binding.workflowIds : [];
      const requestedPublications = requirement.binding && "publicationIds" in requirement.binding ? requirement.binding.publicationIds : [];
      return <div key={requirement.id} style={{ borderTop: "1px solid var(--border)", paddingTop: 7, marginTop: 7 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <strong>{requirement.id} · {requirement.kind === "objects" ? "objects" : requirement.kind === "jobs" ? "jobs" : requirement.kind === "knowledge" ? "published Knowledge" : "structured data"}</strong><span style={{ color: grant?.status === "approved" ? "var(--text2)" : "var(--text3)" }}>
            {grant?.status === "approved" ? `approved · revision ${grant.revision}` : grant?.status === "revoked" ? `revoked · revision ${grant.revision}` : "not approved"}
          </span>
        </div>
        {requiresTables
          ? <div style={{ marginTop: 5, color: "var(--text3)" }}>Requested tables: {requestedTables.join(", ") || "none"}</div>
          : requirement.kind === "jobs"
            ? <div style={{ marginTop: 5, color: "var(--text3)" }}>Approved workflow targets: {requestedWorkflows.join(", ") || "none"}. Dispatch, retry, deadline, concurrency and status are not active until the host jobs adapter is accepted.</div>
            : requirement.kind === "knowledge"
              ? <div style={{ marginTop: 5, color: "var(--text3)" }}>Approved publication targets: {requestedPublications.join(", ") || "none"}. Knowledge search remains unavailable until its host capability and acceptance gates are enabled.</div>
            : <div style={{ marginTop: 5, color: "var(--text3)" }}>Object namespace and access operations are not active until the host object adapter is accepted.</div>}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 8, marginTop: 5 }}>
          <div><div style={{ fontWeight: 600 }}>Allow operations</div>{requirement.operations.map(operation => <label key={operation.id} style={{ display: "flex", gap: 5, alignItems: "center" }}>
            <input type="checkbox" checked={(operations[requirement.id] ?? []).includes(operation.id)} disabled={blocked || !!busyRequirement}
              onChange={event => setOperations(value => ({ ...value, [requirement.id]: toggle(value[requirement.id] ?? [], operation.id, event.target.checked) }))} />{operation.id}
          </label>)}</div>
          {requiresTables && <div><div style={{ fontWeight: 600 }}>Allow tables</div>{requestedTables.map(table => <label key={table} style={{ display: "flex", gap: 5, alignItems: "center" }}>
            <input type="checkbox" checked={(tables[requirement.id] ?? []).includes(table)} disabled={blocked || !!busyRequirement}
              onChange={event => setTables(value => ({ ...value, [requirement.id]: toggle(value[requirement.id] ?? [], table, event.target.checked) }))} />{table}
          </label>)}</div>}
        </div>
        <div style={{ display: "flex", gap: 6, marginTop: 7 }}>
          <button type="button" className="btn-ghost" disabled={blocked || !!busyRequirement || !(operations[requirement.id]?.length)
            || requiresTables && !(tables[requirement.id]?.length)}
            onClick={() => void approve(requirement.id)}>{busyRequirement === requirement.id ? "Saving…" : grant?.status === "approved" ? "Update grant" : "Approve selected access"}</button>
          {grant?.status === "approved" && <button type="button" className="btn-ghost" disabled={!!busyRequirement} onClick={() => void revoke(requirement.id)}>
            {busyRequirement === requirement.id ? "Revoking…" : "Revoke"}</button>}
        </div>
        {blocked && <div role="alert" style={{ color: "var(--text3)", marginTop: 4 }}>This install is active. Pause and stage a reviewed release before changing its resource approval.</div>}
      </div>;
    })}
    {error && <div role="alert" style={{ color: "var(--danger, #d33)", fontSize: 11, marginTop: 6 }}>{error}</div>}
  </div>;
}

function declaredChannelAttachmentModes(manifestText: string): Set<"read_text" | "read_image"> {
  try {
    const value = JSON.parse(manifestText) as {
      channels?: Array<{ attachmentAccess?: { mode?: unknown } }>;
      bundle?: { primitives?: Array<{ kind?: string; attachmentAccess?: { mode?: unknown } }> };
    };
    return new Set([...((Array.isArray(value.channels) ? value.channels : [])), ...(Array.isArray(value.bundle?.primitives) ? value.bundle.primitives.filter(item => item.kind === "channel") : [])]
      .flatMap(channel => channel?.attachmentAccess?.mode === "read_text" || channel?.attachmentAccess?.mode === "read_image" ? [channel.attachmentAccess.mode] : []));
  } catch { return new Set(); }
}

export const CHANNELS: Array<{
  id: ChannelId;
  name: string;
  /** Why an owner would pick this one, in their terms. */
  pitch: string;
  /** Whether Naelao can host the connection, or the owner must bring their own app. */
  pairable: boolean;
  /** What the owner is looking for on the BYO path, in the provider's own words. */
  secretLabel: string;
  where: string;
}> = [
  {
    // First on purpose: free, no business verification, no per-message billing and no 24-hour
    // reply window — the easiest channel for a business with no budget to actually start on.
    id: "telegram",
    name: "Telegram",
    pitch: "Free, instant, works anywhere. The quickest way to start.",
    pairable: true,
    secretLabel: "Webhook Secret Token",
    where: "a token you choose yourself, then pass as secret_token when you call Telegram's setWebhook",
  },
  {
    id: "slack",
    name: "Slack",
    pitch: "For a team that already lives in Slack.",
    pairable: true,
    secretLabel: "Signing Secret",
    where: "Slack app → Basic Information → App Credentials → Signing Secret",
  },
  {
    id: "discord",
    name: "Discord",
    pitch: "For a community server.",
    pairable: true,
    secretLabel: "Public Key",
    where: "Discord Developer Portal → your app → General Information → Public Key",
  },
  {
    id: "whatsapp",
    name: "WhatsApp",
    pitch: "Where most customers already are, in most of the world.",
    pairable: true,
    secretLabel: "App Secret",
    where: "Meta for Developers → your app → Settings → Basic → App Secret",
  },
  {
    id: "email",
    name: "Email",
    pitch: "Your business already has an address — nothing to set up.",
    pairable: false,
    secretLabel: "Webhook Signing Key",
    where: "Your inbound email provider's webhook settings (e.g. Mailgun signing key)",
  },
];

function ExtensionSessionControls({ spaceId, projectId, session, installation }: {
  spaceId: string; projectId: string; session: SessionCredentials; installation: ChannelExtensionInstallation;
}) {
  const enabled = installation.channels.some(channel => channel.session?.enabled);
  const [summary, setSummary] = React.useState<{ activeConversations: number; storedBytes: number; nextExpiryAt: number | null } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const refresh = React.useCallback(async () => {
    const value = await getChannelExtensionSessionSummary(spaceId, projectId, installation.instance_id, session);
    setSummary(value);
  }, [spaceId, projectId, installation.instance_id, session]);
  React.useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    getChannelExtensionSessionSummary(spaceId, projectId, installation.instance_id, session)
      .then(value => { if (!cancelled) setSummary(value); })
      .catch(err => { if (!cancelled) setError(err instanceof Error ? err.message : "Couldn't load retention status."); });
    return () => { cancelled = true; };
  }, [enabled, spaceId, projectId, installation.instance_id, session]);
  if (!enabled) return null;
  async function clear() {
    if (busy || !window.confirm("Delete all saved conversation state for this extension in this project? Message history is not deleted.")) return;
    setBusy(true); setError(null); setNotice(null);
    try {
      const result = await clearChannelExtensionSessionState(spaceId, projectId, installation.instance_id, session);
      await refresh();
      setNotice(`Deleted saved state for ${result.deletedConversations} conversation${result.deletedConversations === 1 ? "" : "s"}.`);
    } catch (err) { setError(err instanceof Error ? err.message : "Couldn't clear saved state."); }
    finally { setBusy(false); }
  }
  return <div style={{ marginTop: 8, fontSize: 11.5, color: "var(--text2)" }}>
    <span>Conversation state: {summary ? `${summary.activeConversations} active · ${summary.storedBytes} bytes` : "loading…"}</span>
    {summary?.nextExpiryAt && <span> · earliest expiry {new Date(summary.nextExpiryAt).toLocaleDateString()}</span>}
    <button type="button" className="btn-ghost" style={{ marginLeft: 8, fontSize: 11 }} disabled={busy || !summary?.activeConversations} onClick={() => void clear()}>
      {busy ? "Clearing…" : "Clear saved state"}
    </button>
    {error && <span role="alert" style={{ display: "block", color: "var(--danger, #b42318)" }}>{error}</span>}
    {notice && <span role="status" style={{ display: "block" }}>{notice}</span>}
  </div>;
}

function ExtensionConnectionControls({ spaceId, projectId, session, installation, connection, canManage, onProviderRevocationsChanged }: {
  spaceId: string; projectId: string; session: SessionCredentials; installation: ChannelExtensionInstallation;
  connection: NonNullable<ChannelExtensionInstallation["connections"]>[number]; canManage: boolean; onProviderRevocationsChanged: () => Promise<void>;
}) {
  const [status, setStatus] = React.useState<ExtensionProviderConnection | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [availableRoutes, setAvailableRoutes] = React.useState<Array<{ id: string; name: string; private: boolean }>>([]);
  const [routingKeys, setRoutingKeys] = React.useState<string[]>([]);
  const [telegramToken, setTelegramToken] = React.useState("");
  const [whatsAppToken, setWhatsAppToken] = React.useState("");
  const [whatsAppPhoneId, setWhatsAppPhoneId] = React.useState("");
  const refresh = React.useCallback(async () => {
    const value = await getExtensionProviderConnection(spaceId, projectId, installation.instance_id, connection.id, session);
    setStatus(value);
    setRoutingKeys(value?.routing_keys ?? []);
  }, [spaceId, projectId, installation.instance_id, connection.id, session]);
  React.useEffect(() => {
    let cancelled = false;
    getExtensionProviderConnection(spaceId, projectId, installation.instance_id, connection.id, session)
      .then(value => { if (!cancelled) { setStatus(value); setRoutingKeys(value?.routing_keys ?? []); } })
      .catch(err => { if (!cancelled) setError(err instanceof Error ? err.message : "Couldn't load connection status."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [spaceId, projectId, installation.instance_id, connection.id, session]);
  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const query = new URLSearchParams(window.location.search);
    if (query.has("extension_connection_error")) setError(`Slack setup did not finish (${query.get("extension_connection_error")}).`);
    if (query.get("extension_connection_connected") === "slack") {
      void refresh().then(() => setNotice("Slack workspace connected to this extension.")).catch(err => setError(err instanceof Error ? err.message : "Couldn't refresh connection status."));
    }
  }, [refresh]);
  async function connect() {
    setBusy(true); setError(null);
    try {
      const result = await startExtensionSlackOAuth(spaceId, projectId, installation.instance_id, connection.id, window.location.href, session);
      window.location.assign(result.authorize_url);
    } catch (err) { setError(err instanceof Error ? err.message : "Couldn't start Slack setup."); setBusy(false); }
  }
  async function disconnect() {
    if (!window.confirm(`Disconnect ${status?.account_label ?? "this Slack workspace"} from ${installation.name}?`)) return;
    setBusy(true); setError(null);
    try {
      const result = await disconnectExtensionProvider(spaceId, projectId, installation.instance_id, connection.id, session);
      await refresh(); await onProviderRevocationsChanged();
      const outcome = result.providerRevocation;
      if (outcome?.action_code === "slack_token_revoked") setNotice("Local access was removed and Slack confirmed that its token was revoked.");
      else if (outcome?.action_code === "telegram_webhook_deleted") setNotice("Local access was removed and Telegram's webhook was deleted. Revoke the bot token in BotFather if it should no longer be usable.");
      else if (outcome?.action_code === "shared_telegram_webhook_retained") setNotice("Local access was removed. The Telegram webhook remains active for another connection using this bot.");
      else if (outcome?.action_code === "whatsapp_subscription_removed") setNotice("Local access was removed and the WhatsApp app subscription was deleted. Revoke the access token in Meta if it should no longer be usable.");
      else if (outcome?.action_code === "shared_whatsapp_subscription_retained") setNotice("Local access was removed. The WhatsApp app subscription remains for another active connection.");
      else if (outcome?.status === "pending") setNotice("Local access was removed. External provider cleanup is pending and can be retried below.");
      else if (outcome?.status === "not_supported") setNotice("Local access was removed. Complete the provider cleanup shown below in the provider console.");
      else setNotice("Local access was removed.");
    }
    catch (err) { setError(err instanceof Error ? err.message : "Couldn't disconnect this provider."); }
    finally { setBusy(false); }
  }
  async function loadRoutes() {
    setBusy(true); setError(null);
    try { setAvailableRoutes(await listExtensionSlackRoutes(spaceId, projectId, installation.instance_id, connection.id, session)); }
    catch (err) { setError(err instanceof Error ? err.message : "Couldn't load Slack conversations."); }
    finally { setBusy(false); }
  }
  async function saveRoutes() {
    setBusy(true); setError(null); setNotice(null);
    try { await saveExtensionSlackRoutes(spaceId, projectId, installation.instance_id, connection.id, routingKeys, session); await refresh(); setNotice("Slack conversation routing saved."); }
    catch (err) { setError(err instanceof Error ? err.message : "Couldn't save Slack routing."); }
    finally { setBusy(false); }
  }
  async function connectTelegram() {
    setBusy(true); setError(null); setNotice(null);
    try { const result = await connectExtensionTelegram(spaceId, projectId, installation.instance_id, connection.id, telegramToken, session); setTelegramToken(""); await refresh(); await onProviderRevocationsChanged(); setNotice(`Telegram ${result.account_label} connected to this extension.`); }
    catch (err) { setError(err instanceof Error ? err.message : "Couldn't connect this Telegram bot."); await Promise.allSettled([refresh(), onProviderRevocationsChanged()]); }
    finally { setBusy(false); }
  }
  async function connectWhatsApp() {
    setBusy(true); setError(null); setNotice(null);
    try { const result = await connectExtensionWhatsApp(spaceId, projectId, installation.instance_id, connection.id, whatsAppToken, whatsAppPhoneId, session); setWhatsAppToken(""); await refresh(); await onProviderRevocationsChanged(); setNotice(`WhatsApp ${result.account_label} connected. Configure Meta's app webhook at ${result.webhook_url} with the verify token supplied by your administrator.`); }
    catch (err) { setError(err instanceof Error ? err.message : "Couldn't connect this WhatsApp number."); await Promise.allSettled([refresh(), onProviderRevocationsChanged()]); }
    finally { setBusy(false); }
  }
  return <div style={{ margin: "6px 0 4px 12px", fontSize: 11.5, color: "var(--text2)" }}>
    <span>{connection.id} · {connection.provider}: {loading ? "checking…" : status?.status === "active" ? `connected to ${status.account_label ?? status.account_id}` : status?.status === "error" || status?.status === "expired" ? "needs reconnect" : "not connected"}</span>
    {canManage && connection.provider === "slack" && <button type="button" className="btn-ghost" style={{ marginLeft: 8, fontSize: 11 }} disabled={busy || loading} onClick={() => void (status?.status === "active" ? disconnect() : connect())}>
      {busy ? "Working…" : status?.status === "active" ? "Disconnect" : "Connect Slack workspace"}
    </button>}
    {canManage && connection.provider === "telegram" && <>
      {status?.status === "active" ? <button type="button" className="btn-ghost" style={{ marginLeft: 8, fontSize: 11 }} disabled={busy || loading} onClick={() => void disconnect()}>{busy ? "Disconnecting…" : "Disconnect Telegram bot"}</button>
        : <form onSubmit={event => { event.preventDefault(); void connectTelegram(); }} style={{ display: "flex", gap: 5, marginTop: 5 }}>
          <input type="password" autoComplete="new-password" aria-label={`Telegram bot token for ${connection.id}`} placeholder="Paste the token from BotFather" value={telegramToken} onChange={change => setTelegramToken(change.target.value)} style={{ minWidth: 220, flex: 1, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 5, padding: 5 }} />
          <button type="submit" className="btn-ghost" disabled={busy || !telegramToken.trim()}>{busy ? "Connecting…" : "Connect Telegram bot"}</button>
        </form>}
      {status?.status !== "active" && <div style={{ marginTop: 3, fontSize: 10.5, color: "var(--text3)" }}>Create a bot with BotFather. The token is sent directly to Naelao’s credential vault and is not shown again.</div>}
    </>}
    {canManage && connection.provider === "whatsapp" && <>
      {status?.status === "active" ? <button type="button" className="btn-ghost" style={{ marginLeft: 8, fontSize: 11 }} disabled={busy || loading} onClick={() => void disconnect()}>{busy ? "Disconnecting…" : "Disconnect WhatsApp"}</button>
        : <form onSubmit={event => { event.preventDefault(); void connectWhatsApp(); }} style={{ display: "flex", flexWrap: "wrap", gap: 5, marginTop: 5 }}>
          <input type="password" autoComplete="new-password" aria-label={`Meta system-user token for ${connection.id}`} placeholder="Meta system-user access token" value={whatsAppToken} onChange={change => setWhatsAppToken(change.target.value)} style={{ minWidth: 220, flex: 1, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 5, padding: 5 }} />
          <input inputMode="numeric" autoComplete="off" aria-label={`WhatsApp phone-number ID for ${connection.id}`} placeholder="WhatsApp phone-number ID" value={whatsAppPhoneId} onChange={change => setWhatsAppPhoneId(change.target.value)} style={{ minWidth: 180, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 5, padding: 5 }} />
          <button type="submit" className="btn-ghost" disabled={busy || !whatsAppToken.trim() || !/^\d{5,32}$/.test(whatsAppPhoneId.trim())}>{busy ? "Connecting…" : "Connect WhatsApp"}</button>
        </form>}
      {status?.status !== "active" && <div style={{ marginTop: 3, fontSize: 10.5, color: "var(--text3)" }}>Use a Meta system-user token with WhatsApp Business Messaging access. It is verified against Meta and stored in Naelao’s credential vault. The shared Meta app webhook must also be configured by an administrator.</div>}
    </>}
    {canManage && connection.provider === "slack" && status?.status === "active" && <div style={{ marginTop: 6 }}>
      <div style={{ fontSize: 11, color: "var(--text3)" }}>Choose where this extension responds. Each Slack conversation can route to only one extension in this Space.</div>
      <button type="button" className="btn-ghost" style={{ marginTop: 4, fontSize: 10.5 }} disabled={busy} onClick={() => void loadRoutes()}>{busy ? "Loading…" : availableRoutes.length ? "Refresh Slack conversations" : "Load Slack conversations"}</button>
      {availableRoutes.length > 0 && <><select multiple aria-label={`Slack conversation routing for ${connection.id}`} value={routingKeys} onChange={change => setRoutingKeys(Array.from(change.target.selectedOptions, option => option.value))} style={{ display: "block", width: "100%", maxWidth: 360, minHeight: 84, marginTop: 5, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 5, padding: 5 }}>
        {availableRoutes.map(item => <option key={item.id} value={item.id}>{item.name}{item.private ? " · private" : ""}</option>)}
      </select><button type="button" className="btn-ghost" style={{ marginTop: 5, fontSize: 10.5 }} disabled={busy || !routingKeys.length} onClick={() => void saveRoutes()}>{busy ? "Saving…" : `Route ${routingKeys.length} conversation${routingKeys.length === 1 ? "" : "s"}`}</button></>}
      {availableRoutes.length === 0 && !busy && <span style={{ display: "block", marginTop: 3 }}>Select a conversation the bot has joined before routing messages to this extension.</span>}
    </div>}
    {error && <span role="alert" style={{ display: "block", color: "var(--danger, #b42318)" }}>{error}</span>}
    {notice && <span role="status" style={{ display: "block" }}>{notice}</span>}
  </div>;
}

function ExtensionInboxNotes({ spaceId, projectId, installationId, eventId, session }: { spaceId: string; projectId: string; installationId: string; eventId: string; session: SessionCredentials }) {
  const [notes, setNotes] = React.useState<ChannelExtensionInboxNote[]>([]);
  const [draft, setDraft] = React.useState("");
  const [loaded, setLoaded] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  async function load() {
    setBusy(true); setError(null);
    try { setNotes(await listChannelExtensionInboxNotes(spaceId, projectId, installationId, eventId, session)); setLoaded(true); }
    catch (err) { setError(err instanceof Error ? err.message : "Couldn't load team notes."); }
    finally { setBusy(false); }
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    setBusy(true); setError(null);
    try { const note = await addChannelExtensionInboxNote(spaceId, projectId, installationId, eventId, text, session); setNotes(current => [...current, note]); setLoaded(true); setDraft(""); }
    catch (err) { setError(err instanceof Error ? err.message : "Couldn't save team note."); }
    finally { setBusy(false); }
  }
  return <details style={{ marginTop: 6 }} onToggle={event => { if (event.currentTarget.open && !loaded && !busy) void load(); }}>
    <summary style={{ cursor: "pointer", color: "var(--text2)" }}>Team-only notes ({loaded ? notes.length : "view"})</summary>
    {notes.map(note => <div key={note.note_id} style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", padding: "5px 0", borderBottom: "1px solid var(--border)" }}>
      <span style={{ color: "var(--text3)" }}>{note.actor_id} · {new Date(note.created_at).toLocaleString()}</span><br />{note.note_text}
    </div>)}
    {busy && <div role="status">Loading or saving…</div>}
    {error && <div role="alert" style={{ color: "var(--danger, #b42318)" }}>{error}<button type="button" className="btn-ghost" onClick={() => void load()}>Retry</button></div>}
    <form onSubmit={submit} style={{ display: "flex", gap: 5, marginTop: 6 }}>
      <input aria-label="Internal team note" value={draft} onChange={change => setDraft(change.target.value)} maxLength={2000} placeholder="Add a private note for your team" style={{ flex: 1, minWidth: 0, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 5, padding: 5 }} />
      <button type="submit" className="btn-ghost" disabled={busy || !draft.trim()}>Add note</button>
    </form>
  </details>;
}

function ExtensionInbox({ spaceId, projectId, session, installation }: { spaceId: string; projectId: string; session: SessionCredentials; installation: ChannelExtensionInstallation }) {
  const [events, setEvents] = React.useState<ChannelExtensionInboxEvent[]>([]);
  const [spaceMembers, setSpaceMembers] = React.useState<Array<{ end_user_id: string; display_name?: string | null; role: string; status: string }>>([]);
  const [slaMinutes, setSlaMinutes] = React.useState("60");
  const [slaConfigured, setSlaConfigured] = React.useState(false);
  const [savingSla, setSavingSla] = React.useState(false);
  const [pausedEvents, setPausedEvents] = React.useState<Set<string>>(() => new Set());
  const [cursor, setCursor] = React.useState<{ before: number; beforeId: string } | null>(null);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [takingOver, setTakingOver] = React.useState<string | null>(null);
  const [assigning, setAssigning] = React.useState<string | null>(null);
  const [deletingConversation, setDeletingConversation] = React.useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = React.useState<Record<string, string>>({});
  const [replyingTo, setReplyingTo] = React.useState<string | null>(null);
  const [exportingConversation, setExportingConversation] = React.useState<string | null>(null);
  const [replayDrafts, setReplayDrafts] = React.useState<Record<string, string>>({});
  const [replayStartingStates, setReplayStartingStates] = React.useState<Record<string, "empty" | "current">>({});
  const [replayResults, setReplayResults] = React.useState<Record<string, ChannelExtensionReplayResult>>({});
  const [replayErrors, setReplayErrors] = React.useState<Record<string, string>>({});
  const [replayingEvent, setReplayingEvent] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    let cancelled = false;
    Promise.all([listChannelExtensionInbox(spaceId, projectId, installation.instance_id, session), listSpaceMembers(spaceId, session), getChannelExtensionInboxSla(spaceId, projectId, installation.instance_id, session)])
      .then(([page, members, policy]) => { if (!cancelled) { setEvents(page.events); setSpaceMembers(members); setSlaConfigured(!!policy); if (policy) setSlaMinutes(String(policy.first_response_seconds / 60)); setCursor(page.next_before !== null && page.next_before_id ? { before: page.next_before, beforeId: page.next_before_id } : null); } })
      .catch(err => { if (!cancelled) setError(err instanceof Error ? err.message : "Couldn't load extension inbox events."); });
    return () => { cancelled = true; };
  }, [spaceId, projectId, installation.instance_id, session]);
  async function saveSla() {
    if (savingSla) return;
    setSavingSla(true); setError(null);
    try { const policy = await setChannelExtensionInboxSla(spaceId, projectId, installation.instance_id, Number(slaMinutes) * 60, session); setSlaConfigured(true); setSlaMinutes(String(policy.first_response_seconds / 60)); }
    catch (err) { setError(err instanceof Error ? err.message : "Couldn't update the first-response target."); }
    finally { setSavingSla(false); }
  }
  async function loadMore() {
    if (!cursor || loadingMore) return;
    setLoadingMore(true); setError(null);
    try {
      const page = await listChannelExtensionInbox(spaceId, projectId, installation.instance_id, session, cursor);
      setEvents(current => [...current, ...page.events]);
      setCursor(page.next_before !== null && page.next_before_id ? { before: page.next_before, beforeId: page.next_before_id } : null);
    } catch (err) { setError(err instanceof Error ? err.message : "Couldn't load older inbox events."); }
    finally { setLoadingMore(false); }
  }
  async function takeOver(eventId: string) {
    if (takingOver || !window.confirm("Pause the automatic handler for this customer's conversation so a team member can take over?")) return;
    setTakingOver(eventId); setError(null);
    try {
      const result = await takeOverChannelExtensionInboxEvent(spaceId, projectId, installation.instance_id, eventId, session);
      setPausedEvents(current => new Set(current).add(eventId));
      if (result.paused_pending_reply) setError("Automatic handling is paused; the pending event needs a team member reply.");
    } catch (err) { setError(err instanceof Error ? err.message : "Couldn't pause this conversation."); }
    finally { setTakingOver(null); }
  }
  async function setAssignment(event: ChannelExtensionInboxEvent, nextAssignee: string | null) {
    if (assigning) return;
    if (event.assigned_to === nextAssignee) return;
    setAssigning(event.event_id); setError(null);
    try {
      await assignChannelExtensionInboxEvent(spaceId, projectId, installation.instance_id, event.event_id, nextAssignee, event.assigned_to ?? null, session);
      setEvents(current => current.map(item => item.event_id === event.event_id ? { ...item, assigned_to: nextAssignee, assigned_by: session.endUserId, assigned_at: nextAssignee ? Date.now() : null } : item));
    } catch (err) { setError(err instanceof Error ? err.message : "Couldn't update inbox assignment."); }
    finally { setAssigning(null); }
  }
  async function deleteConversation(eventId: string) {
    if (deletingConversation || !window.confirm("Permanently delete this conversation's stored inbox history and extension session data? This does not delete messages held by the external provider.")) return;
    setDeletingConversation(eventId); setError(null);
    try {
      await deleteChannelExtensionConversation(spaceId, projectId, installation.instance_id, eventId, session);
      const page = await listChannelExtensionInbox(spaceId, projectId, installation.instance_id, session);
      setEvents(page.events); setCursor(page.next_before !== null && page.next_before_id ? { before: page.next_before, beforeId: page.next_before_id } : null);
      setPausedEvents(new Set());
    } catch (err) { setError(err instanceof Error ? err.message : "Couldn't delete this conversation's stored data."); }
    finally { setDeletingConversation(null); }
  }
  async function sendHumanReply(eventId: string) {
    const text = replyDrafts[eventId]?.trim() ?? "";
    if (replyingTo || !text) return;
    setReplyingTo(eventId); setError(null);
    try {
      await replyToChannelExtensionEvent(spaceId, projectId, installation.instance_id, eventId, text, session);
      setReplyDrafts(current => ({ ...current, [eventId]: "" }));
      const page = await listChannelExtensionInbox(spaceId, projectId, installation.instance_id, session);
      setEvents(page.events); setCursor(page.next_before !== null && page.next_before_id ? { before: page.next_before, beforeId: page.next_before_id } : null);
    } catch (err) { setError(err instanceof Error ? err.message : "Couldn't send the reply. Check the provider inbox before retrying an uncertain delivery."); }
    finally { setReplyingTo(null); }
  }
  async function exportConversation(eventId: string) {
    if (exportingConversation) return;
    setExportingConversation(eventId); setError(null);
    try {
      const transcript = await exportChannelExtensionConversation(spaceId, projectId, installation.instance_id, eventId, session);
      const url = URL.createObjectURL(new Blob([JSON.stringify(transcript, null, 2)], { type: "application/json" }));
      const link = document.createElement("a"); link.href = url; link.download = `conversation-${new Date().toISOString().slice(0, 10)}.json`;
      link.click(); URL.revokeObjectURL(url);
    } catch (err) { setError(err instanceof Error ? err.message : "Couldn't export this conversation."); }
    finally { setExportingConversation(null); }
  }
  async function replayEvent(event: ChannelExtensionInboxEvent) {
    if (replayingEvent) return;
    const replayText = replayDrafts[event.event_id] ?? event.text;
    if (!replayText.trim() || replayText.length > 2_000 || new TextEncoder().encode(replayText).byteLength > 8_000) return;
    setReplayingEvent(event.event_id);
    setReplayResults(current => { const next = { ...current }; delete next[event.event_id]; return next; });
    setReplayErrors(current => ({ ...current, [event.event_id]: "" }));
    try {
      const result = await replayChannelExtensionEvent(spaceId, session, {
        project_id: projectId,
        extension_instance_id: installation.instance_id,
        source_event_id: event.event_id,
        replay_text: replayText,
        starting_state: replayStartingStates[event.event_id] ?? "empty",
      });
      setReplayResults(current => ({ ...current, [event.event_id]: result }));
    } catch (err) {
      setReplayErrors(current => ({ ...current, [event.event_id]: err instanceof Error ? err.message : "Couldn't replay this inbox event." }));
    } finally { setReplayingEvent(null); }
  }
  return <details style={{ marginTop: 8 }}>
    <summary style={{ cursor: "pointer", fontSize: 11.5 }}>Customer inbox ({events.length}{events.some(event => event.response_due_at !== null && event.response_due_at !== undefined && event.response_due_at < Date.now()) ? ` · ${events.filter(event => event.response_due_at !== null && event.response_due_at !== undefined && event.response_due_at < Date.now()).length} overdue` : ""})</summary>
    {error && <div role="alert" style={{ color: "var(--danger, #b42318)", fontSize: 11, marginTop: 6 }}>{error}</div>}
    <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 7, fontSize: 11 }}>
      <label htmlFor={`inbox-sla-${installation.instance_id}`}>First response target</label>
      <select id={`inbox-sla-${installation.instance_id}`} value={slaMinutes} onChange={e => setSlaMinutes(e.target.value)} style={{ background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 5, padding: "3px 5px" }}>
        {[5, 15, 30, 60, 240, 1440, 10080].map(minutes => <option key={minutes} value={minutes}>{minutes < 60 ? `${minutes} minutes` : minutes < 1440 ? `${minutes / 60} hours` : `${minutes / 1440} days`}</option>)}
      </select>
      <button type="button" className="btn-ghost" disabled={savingSla} onClick={() => void saveSla()}>{savingSla ? "Saving…" : slaConfigured ? "Update" : "Set target"}</button>
      {!slaConfigured && <span style={{ color: "var(--text3)" }}>Not configured</span>}
    </div>
    {!error && events.length === 0 && <div style={{ color: "var(--text3)", fontSize: 11, marginTop: 6 }}>No events for this installation yet.</div>}
    {events.map(event => <article key={event.event_id} style={{ marginTop: 7, padding: 8, border: "1px solid var(--border)", borderRadius: 6, fontSize: 11 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}><span>{event.channel} · {event.status}{event.customer_test && <strong style={{ marginLeft: 6, color: "var(--accent, #176b87)" }}>Customer phone test</strong>}{event.response_due_at !== null && event.response_due_at !== undefined && <strong style={{ color: event.response_due_at < Date.now() ? "var(--danger, #b42318)" : "var(--text3)", marginLeft: 6 }}>{event.response_due_at < Date.now() ? "Overdue" : `Due ${new Date(event.response_due_at).toLocaleString()}`}</strong>}</span><time>{new Date(event.created_at).toLocaleString()}</time></div>
      <div style={{ marginTop: 4, color: "var(--text2)" }}>
        <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>Assignee
          <select aria-label={`Assign inbox event ${event.event_id}`} value={event.assigned_to ?? ""} disabled={!!assigning} onChange={change => void setAssignment(event, change.target.value || null)} style={{ maxWidth: 180, marginLeft: 4, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 5, padding: "3px 5px" }}>
            <option value="">Unassigned</option>
            {spaceMembers.filter(member => member.status === "active" && member.role !== "viewer").map(member => <option key={member.end_user_id} value={member.end_user_id}>{member.display_name || member.end_user_id}</option>)}
          </select>
        </label>
      </div>
      <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", marginTop: 5 }}>{event.text}</div>
      {event.reply_text && <div style={{ color: "var(--text2)", marginTop: 5 }}>Reply: {event.reply_text}</div>}
      {event.human_reply_text && <div style={{ color: "var(--text2)", marginTop: 5 }}>Team reply ({event.human_reply_status}): {event.human_reply_text}</div>}
      {event.error_code && <div role="status" style={{ color: "var(--danger, #b42318)", marginTop: 5 }}>Issue: {event.error_code}</div>}
      {event.channel === "whatsapp" && <section aria-label="Isolated conversation replay" style={{ display: "grid", gap: 5, marginTop: 8, paddingTop: 7, borderTop: "1px solid var(--border)" }}>
        <strong>Replay this customer event in isolation</strong>
        <label htmlFor={`extension-replay-input-${event.event_id}`}>Replay input</label>
        <textarea id={`extension-replay-input-${event.event_id}`} maxLength={2_000} rows={3}
          value={replayDrafts[event.event_id] ?? event.text} disabled={replayingEvent === event.event_id}
          onChange={change => setReplayDrafts(current => ({ ...current, [event.event_id]: change.target.value }))}
          style={{ width: "100%", boxSizing: "border-box", background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 6, padding: 7, font: "inherit" }} />
        <small style={{ color: "var(--text3)" }}>Edit or redact this copy before replay. The edited text is used for this run and is not saved.</small>
        <label htmlFor={`extension-replay-state-${event.event_id}`}>Starting extension state</label>
        <select id={`extension-replay-state-${event.event_id}`} value={replayStartingStates[event.event_id] ?? "empty"}
          disabled={replayingEvent === event.event_id}
          onChange={change => setReplayStartingStates(current => ({ ...current, [event.event_id]: change.target.value as "empty" | "current" }))}
          style={{ width: "fit-content", background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 5, padding: "3px 5px" }}>
          <option value="empty">Fresh state</option><option value="current">Current saved state snapshot</option>
        </select>
        <button type="button" className="btn-ghost" style={{ width: "fit-content", fontSize: 10.5 }}
          disabled={!!replayingEvent || !((replayDrafts[event.event_id] ?? event.text).trim())
            || (replayDrafts[event.event_id] ?? event.text).length > 2_000
            || new TextEncoder().encode(replayDrafts[event.event_id] ?? event.text).byteLength > 8_000}
          onClick={() => void replayEvent(event)}>
          {replayingEvent === event.event_id ? "Replaying…" : "Replay in isolation"}
        </button>
        {replayErrors[event.event_id] && <div role="alert" style={{ color: "var(--danger, #b42318)" }}>{replayErrors[event.event_id]}</div>}
        {replayResults[event.event_id] && <div role="status" style={{ display: "grid", gap: 4, marginTop: 3, color: "var(--text2)" }}>
          <strong>Simulated outcome · source event was {replayResults[event.event_id]!.source_status}</strong>
          <small>Replay snapshot: active installation {replayResults[event.event_id]!.installation_version} · handler {replayResults[event.event_id]!.handler_sha256.slice(0, 12)} · settings {replayResults[event.event_id]!.settings_snapshot.source}{replayResults[event.event_id]!.settings_snapshot.revision === null ? "" : ` revision ${replayResults[event.event_id]!.settings_snapshot.revision}`}</small>
          <small>Original handler {replayResults[event.event_id]!.source_handler_sha256?.slice(0, 12) ?? "unknown"} · settings hash {replayResults[event.event_id]!.settings_snapshot.sha256?.slice(0, 12) ?? "none"}</small>
          <small>Starting state: {replayResults[event.event_id]!.starting_state.source}{replayResults[event.event_id]!.starting_state.source === "current" ? ` · ${replayResults[event.event_id]!.starting_state.bytes} bytes snapshotted · ${replayResults[event.event_id]!.starting_state.sha256.slice(0, 12)}` : " · empty"}</small>
          {replayResults[event.event_id]!.handoff && <div><strong>Would route to staff review</strong><small style={{ display: "block" }}>No inbox item or notification was created by this replay.</small></div>}
          {replayResults[event.event_id]!.reply && <div>Simulated reply (not sent): {replayResults[event.event_id]!.reply!.text}</div>}
          {replayResults[event.event_id]!.answer_request && <div>Proposed answer (not generated): {replayResults[event.event_id]!.answer_request!.question}</div>}
          {replayResults[event.event_id]!.staged_session_updates && <details><summary>Proposed session updates (not saved)</summary><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{JSON.stringify(replayResults[event.event_id]!.staged_session_updates, null, 2)}</pre></details>}
          <small>Knowledge and tools used simulated no-op adapters. No attachments were read, messages sent, or customer state changed.</small>
        </div>}
      </section>}
      <ExtensionInboxNotes spaceId={spaceId} projectId={projectId} installationId={installation.instance_id} eventId={event.event_id} session={session} />
      <button type="button" className="btn-ghost" style={{ marginTop: 6, fontSize: 10.5 }} disabled={!!exportingConversation} onClick={() => void exportConversation(event.event_id)}>
        {exportingConversation === event.event_id ? "Exporting…" : "Export stored conversation"}
      </button>
      {(event.human_takeover || pausedEvents.has(event.event_id)) && <div role="status" style={{ marginTop: 5 }}>Automatic handling paused for this conversation. Reply through your connected provider inbox.</div>}
      <button type="button" className="btn-ghost" style={{ marginTop: 6, fontSize: 10.5 }} disabled={!!takingOver || event.human_takeover || pausedEvents.has(event.event_id) || event.status === "running" || event.status === "delivering"} onClick={() => void takeOver(event.event_id)}>
        {takingOver === event.event_id ? "Pausing…" : event.human_takeover || pausedEvents.has(event.event_id) ? "Bot paused" : "Pause bot for this conversation"}
      </button>
      <button type="button" className="btn-ghost" style={{ margin: "6px 0 0 6px", fontSize: 10.5 }} disabled={!!deletingConversation || event.status === "running" || event.status === "processing" || event.status === "delivering"} onClick={() => void deleteConversation(event.event_id)}>
        {deletingConversation === event.event_id ? "Deleting…" : "Delete stored conversation data"}
      </button>
      {event.human_takeover && <div style={{ display: "grid", gap: 5, marginTop: 7 }}>
        <label htmlFor={`extension-reply-${event.event_id}`}>Team reply</label>
        <textarea id={`extension-reply-${event.event_id}`} maxLength={2000} rows={3} value={replyDrafts[event.event_id] ?? ""} disabled={!!event.human_reply_status || !!replyingTo}
          onChange={e => setReplyDrafts(current => ({ ...current, [event.event_id]: e.target.value }))} placeholder="Write a reply to send through the connected channel" style={{ width: "100%", boxSizing: "border-box", background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 6, padding: 7, font: "inherit" }} />
        <button type="button" className="btn-ghost" style={{ justifySelf: "start", fontSize: 10.5 }} disabled={!!replyingTo || !!event.human_reply_status || !replyDrafts[event.event_id]?.trim()} onClick={() => void sendHumanReply(event.event_id)}>
          {replyingTo === event.event_id ? "Sending…" : event.human_reply_status === "sent" ? "Team reply sent" : event.human_reply_status === "uncertain" ? "Delivery uncertain — check provider" : "Send team reply"}
        </button>
      </div>}
    </article>)}
    {cursor && <button type="button" className="btn-ghost" style={{ marginTop: 8, fontSize: 11 }} disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? "Loading…" : "Load older events"}</button>}
  </details>;
}

function confirmExtensionAuthorityExpansion(
  current: { permissions?: string[]; capabilities?: string[] } | undefined,
  target: { declaredPermissions?: string[]; capabilityRequirements?: string[] },
): boolean | null {
  if (!current) return false;
  const permissions = (target.declaredPermissions ?? []).filter(value => !(current.permissions ?? []).includes(value)).sort();
  const capabilities = (target.capabilityRequirements ?? []).filter(value => !(current.capabilities ?? []).includes(value)).sort();
  if (!permissions.length && !capabilities.length) return false;
  return window.confirm([
    "This package update adds authority to the selected installation.",
    ...(permissions.length ? [`Added permissions: ${permissions.join(", ")}`] : []),
    ...(capabilities.length ? [`Added capabilities: ${capabilities.join(", ")}`] : []),
    "Approve this permission and capability expansion?",
  ].join("\n\n"));
}

function ExtensionReleaseControls({ spaceId, projectId, session, installation }: { spaceId: string; projectId: string; session: SessionCredentials; installation: { instance_id: string; extension_id: string; version?: string; release_version?: string | null; generation?: number; manifest_sha256?: string | null; permissions?: string[]; capabilities?: string[] } }) {
  const [releases, setReleases] = React.useState<ExtensionRelease[]>([]);
  const [selected, setSelected] = React.useState("");
  const [updateReview, setUpdateReview] = React.useState<ProjectExtensionUpdateReview | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const refresh = React.useCallback(() => listProjectExtensionReleases(spaceId, projectId, installation.extension_id, session).then(setReleases), [spaceId, projectId, installation.extension_id, session]);
  React.useEffect(() => { let live = true; void refresh().catch(err => { if (live) setError(err instanceof Error ? err.message : "Release history unavailable."); }); return () => { live = false; }; }, [refresh]);
  const target = releases.find(release => release.version === selected);
  const review = projectExtensionRollbackReview(target, installation);
  const addedPermissions = review?.addedPermissions ?? [];
  const addedCapabilities = review?.addedCapabilities ?? [];
  const expandsAccess = addedPermissions.length > 0 || addedCapabilities.length > 0;
  async function reviewUpdate() {
    if (!selected || !installation.generation || !installation.manifest_sha256 || !installation.release_version) return;
    setBusy(true); setError(null); setUpdateReview(null);
    try { setUpdateReview(await reviewProjectExtensionUpdate(spaceId, projectId, installation.instance_id, {
      candidateVersion: selected, expectedGeneration: installation.generation,
      expectedCurrentVersion: installation.release_version, expectedManifestSha256: installation.manifest_sha256,
    }, session)); }
    catch (err) { setError(err instanceof Error ? err.message : "Update review failed."); }
    finally { setBusy(false); }
  }
  async function rollback() {
    if (!selected) return;
    const authority = [
      ...(addedPermissions.length ? [`Added permissions: ${addedPermissions.join(", ")}`] : []),
      ...(addedCapabilities.length ? [`Added capabilities: ${addedCapabilities.join(", ")}`] : []),
    ];
    const prompt = [`Roll back this installation of ${installation.extension_id} to version ${selected}?`,
      `This affects installation ${installation.instance_id} in project ${projectId}.`,
      ...(authority.length ? [authority.join("\n"), "Approve this permission and capability expansion?"] : []),
    ].join("\n\n");
    if (!window.confirm(prompt)) return;
    setBusy(true); setError(null);
    try { await rollbackProjectExtension(spaceId, projectId, installation.extension_id, installation.instance_id, installation.release_version ?? null, selected, expandsAccess, session); setSelected(""); await refresh(); window.location.reload(); }
    catch (err) { setError(err instanceof Error ? err.message : "Rollback failed."); }
    finally { setBusy(false); }
  }
  return <div style={{ marginTop: 7, fontSize: 11.5 }}>
    <span>Active package version: {installation.version ?? "legacy"}</span>
    <select aria-label={`Rollback version for ${installation.extension_id}`} value={selected} onChange={event => setSelected(event.target.value)} style={{ marginLeft: 8, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 6, padding: "4px 6px" }}>
      <option value="">Choose verified release…</option>
      {releases.filter(release => release.signatureValid && release.version !== installation.version).map(release => <option key={release.version} value={release.version}>{release.version}</option>)}
    </select>
    <button type="button" className="btn-ghost" disabled={busy || !selected || !installation.generation || !installation.manifest_sha256 || !installation.release_version} onClick={() => void reviewUpdate()}>Review update</button>
    <button type="button" className="btn-ghost" disabled={busy || !selected || !review || review.publisherRevoked} onClick={() => void rollback()}>{busy ? "Rolling back…" : "Rollback"}</button>
    {selected && review && <div style={{ marginTop: 5, color: "var(--text3)", fontSize: 10.5 }}>
      Signed release {review.version} · artifact SHA-256 <code>{review.artifactSha256}</code> · publisher {review.publisherId ?? "unknown"} · key {review.publisherKeyId ?? "unknown"}{review.publisherRevoked ? " · publisher key revoked; rollback unavailable" : ""}
      {(addedPermissions.length > 0 || addedCapabilities.length > 0) && <div>Additional authority: {[...(addedPermissions.length ? [`permissions ${addedPermissions.join(", ")}`] : []), ...(addedCapabilities.length ? [`capabilities ${addedCapabilities.join(", ")}`] : [])].join("; ")}</div>}
    </div>}
    {selected && !review && <div role="alert" style={{ marginTop: 5, color: "var(--warning, #b54708)", fontSize: 10.5 }}>This release is missing a complete verified publisher identity or artifact pin; rollback is unavailable.</div>}
    {updateReview && <div role="status" style={{ marginTop: 6, padding: 7, border: "1px solid var(--border)", borderRadius: 6 }}>
      <div>Verified candidate {updateReview.candidate.version} · publisher {updateReview.candidate.publisher_id} · key <code>{updateReview.candidate.publisher_key_id}</code></div>
      <div>Authority changes: permissions +{updateReview.permissions.added.length}/−{updateReview.permissions.removed.length}; capabilities +{updateReview.capabilities.added.length}/−{updateReview.capabilities.removed.length}.</div>
      <div><strong>Host-managed resource declaration changes</strong>
        {(["added", "changed", "removed"] as const).map(kind => <div key={kind}>
          <div>{kind[0]!.toUpperCase() + kind.slice(1)}: {updateReview.resource_requirements[kind].length || "none"}</div>
          {updateReview.resource_requirements[kind].map((requirement, index) => <pre key={`${requirement.id}:${index}`}
            style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: "3px 0", maxHeight: 180, overflow: "auto" }}>
            {JSON.stringify("before" in requirement ? { id: requirement.id, before: requirement.before, after: requirement.after } : requirement, null, 2)}
          </pre>)}
        </div>)}
        <div>Declarations request access; this update review does not grant resources. Each grant still requires separate owner approval and current host authorization.</div>
      </div>
      <div>Dependencies: {updateReview.dependencies.added.length} added, {updateReview.dependencies.changed.length} changed, {updateReview.dependencies.removed.length} removed.</div>
      <div>Price terms are unknown. {updateReview.apply_block_reason}; this review does not change the installation.</div>
    </div>}
    {selected && expandsAccess && <div role="status" style={{ marginTop: 5, color: "var(--warning, #b54708)" }}>
      This release adds authority: {[...(addedPermissions.length ? [`permissions: ${addedPermissions.join(", ")}`] : []), ...(addedCapabilities.length ? [`capabilities: ${addedCapabilities.join(", ")}`] : [])].join("; ")}.
      Review and explicitly approve this change in the confirmation before rollback.
    </div>}
    {error && <span role="alert" style={{ display: "block", color: "var(--danger, #b42318)" }}>{error}</span>}
  </div>;
}

export function ChannelConnect({
  spaceId,
  session,
  projectId,
  channels,
  canManage,
  onChanged,
}: {
  spaceId: string;
  session: SessionCredentials;
  projectId?: string | null;
  channels: ChannelLink[];
  canManage: boolean;
  onChanged: () => void;
}) {
  const [open, setOpen] = React.useState<ChannelId | null>(null);
  const [advanced, setAdvanced] = React.useState<ChannelId | null>(null);
  const [pairing, setPairing] = React.useState<ChannelPairing | null>(null);
  const [secret, setSecret] = React.useState("");
  const [mediaAccessToken, setMediaAccessToken] = React.useState("");
  const [whatsappPhoneNumberId, setWhatsappPhoneNumberId] = React.useState("");
  const [whatsappAccessToken, setWhatsappAccessToken] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [customerTestMessage, setCustomerTestMessage] = React.useState("");
  const [customerTestResult, setCustomerTestResult] = React.useState<CustomerChannelSimulationResult | null>(null);
  const [customerTestError, setCustomerTestError] = React.useState<string | null>(null);
  const [customerTestBusy, setCustomerTestBusy] = React.useState(false);
  const [webhookUrl, setWebhookUrl] = React.useState<{ channel: string; url: string } | null>(null);
  const [extensionInstallations, setExtensionInstallations] = React.useState<ChannelExtensionInstallation[]>([]);
  const [publisherKeys, setPublisherKeys] = React.useState<ExtensionPublisherKey[]>([]);
  const [providerRevocations, setProviderRevocations] = React.useState<ExtensionProviderRevocationOutcome[]>([]);
  const [retryingProviderRevocation, setRetryingProviderRevocation] = React.useState<string | null>(null);
  const [publisherRevocations, setPublisherRevocations] = React.useState<Record<string, Pick<ExtensionPublisherRevocationReceipt, "status" | "active_work_count" | "updated_at">>>({});
  const [publisherNotice, setPublisherNotice] = React.useState<string | null>(null);
  const [newPublisherId, setNewPublisherId] = React.useState("pub_my_team");
  const [newPublisherPublicKey, setNewPublisherPublicKey] = React.useState("");
  const [otherProjectInstallations, setOtherProjectInstallations] = React.useState<ContainerInstallation[]>([]);
  const [recoveringProjectUpdate, setRecoveringProjectUpdate] = React.useState<string | null>(null);
  const [settingsOnlyInstallations, setSettingsOnlyInstallations] = React.useState<ContainerInstallation[]>([]);
  const [runtimeCatalogue, setRuntimeCatalogue] = React.useState<RuntimeCatalogueEntry[]>([]);
  const [runtimeSlotLimit, setRuntimeSlotLimit] = React.useState<number | null>(null);
  const [runtimeCatalogueError, setRuntimeCatalogueError] = React.useState<string | null>(null);
  const [installingRuntime, setInstallingRuntime] = React.useState<string | null>(null);
  const [extensionLoadError, setExtensionLoadError] = React.useState<string | null>(null);
  const [mediaCapabilities, setMediaCapabilities] = React.useState<ChannelMediaCapabilities | null>(null);
  const [mediaCapabilitiesError, setMediaCapabilitiesError] = React.useState(false);
  const [extensionNotice, setExtensionNotice] = React.useState<string | null>(null);
  const [extensionsLoading, setExtensionsLoading] = React.useState(false);
  const [installDialogOpen, setInstallDialogOpen] = React.useState(false);
  const [installManifestDraft, setInstallManifestDraft] = React.useState("");
  const [installSourcesDraft, setInstallSourcesDraft] = React.useState("");
  const [installingExtension, setInstallingExtension] = React.useState(false);
  const [removingExtension, setRemovingExtension] = React.useState<string | null>(null);
  const [changingExtension, setChangingExtension] = React.useState<string | null>(null);
  const [installScope, setInstallScope] = React.useState<"PROJECT_BOUND" | "PROJECT_SHARED">("PROJECT_BOUND");
  const [confirmUpgrade, setConfirmUpgrade] = React.useState(false);
  const [attachmentAccessApproved, setAttachmentAccessApproved] = React.useState(false);
  const [canvasManifestDraft, setCanvasManifestDraft] = React.useState("");
  const [canvasArtifactsDraft, setCanvasArtifactsDraft] = React.useState("");
  const [canvasInstallConfirmed, setCanvasInstallConfirmed] = React.useState(false);
  const [canvasInstanceKey, setCanvasInstanceKey] = React.useState("default");
  const [canvasPublisherKeyId, setCanvasPublisherKeyId] = React.useState("");
  const [canvasPublisherSignature, setCanvasPublisherSignature] = React.useState("");
  const [canvasProvenance, setCanvasProvenance] = React.useState<{ manifest: string; artifacts: string; digest: string; sourceCount: number; sourceBytes: number } | null>(null);

  React.useEffect(() => {
    setCustomerTestMessage("");
    setCustomerTestResult(null);
    setCustomerTestError(null);
  }, [spaceId, projectId]);

  React.useEffect(() => {
    let current = true;
    setCanvasProvenance(null);
    if (canvasManifestDraft.trim() && canvasArtifactsDraft.trim()) {
      void previewExtensionPublisherProvenance(canvasManifestDraft, canvasArtifactsDraft).then(result => {
        if (current) setCanvasProvenance({ manifest: canvasManifestDraft, artifacts: canvasArtifactsDraft,
          digest: result.signingPayloadSha256, sourceCount: result.sourceCount, sourceBytes: result.sourceBytes });
      }).catch(() => { if (current) setCanvasProvenance(null); });
    }
    return () => { current = false; };
  }, [canvasManifestDraft, canvasArtifactsDraft]);

  // Give the installer a readable map of the package graph before the owner approves raw JSON.
  // Deliberately project only public manifest fields; never echo arbitrary manifest values here.
  const bundlePreview = React.useMemo(() => {
    if (!canvasManifestDraft.trim()) return null;
    try {
      const root = JSON.parse(canvasManifestDraft) as Record<string, unknown>;
      const bundle = root && typeof root.bundle === "object" && root.bundle !== null ? root.bundle as Record<string, unknown> : null;
      if (!bundle) return { error: "No versioned bundle found." };
      const primitives = Array.isArray(bundle.primitives) ? bundle.primitives.filter((item): item is Record<string, unknown> => !!item && typeof item === "object" && !Array.isArray(item)) : [];
      const roles = Array.isArray(bundle.workerRoles) ? bundle.workerRoles.filter((item): item is Record<string, unknown> => !!item && typeof item === "object" && !Array.isArray(item)) : [];
      const connections = Array.isArray(bundle.connections) ? bundle.connections.filter((item): item is Record<string, unknown> => !!item && typeof item === "object" && !Array.isArray(item)) : [];
      const knowledge = Array.isArray(bundle.knowledge) ? bundle.knowledge.filter((item): item is Record<string, unknown> => !!item && typeof item === "object" && !Array.isArray(item)) : [];
      const resourcePreview = previewExtensionResourceRequirements(root.resourceRequirements);
      return {
        id: typeof bundle.id === "string" ? bundle.id : "Unknown extension",
        version: typeof bundle.version === "string" ? bundle.version : "Unknown version",
        primitives: primitives.map(item => ({ id: typeof item.id === "string" ? item.id : "unnamed", kind: typeof item.kind === "string" ? item.kind : "unknown",
          detail: item.kind === "workflow" && typeof item.entry === "string" ? item.entry : item.kind === "canvas" && typeof item.component === "string" ? item.component : undefined,
          scope: typeof item.scope === "string" ? item.scope : undefined,
          hasSchema: item.kind === "gadget" && typeof item.schemaSql === "string",
          migrations: Array.isArray(item.migrations) ? item.migrations.slice(0, 128).flatMap(migration => {
            if (!migration || typeof migration !== "object" || Array.isArray(migration)) return [];
            const row = migration as Record<string, unknown>;
            return Number.isSafeInteger(row.version) && Number(row.version) > 0 && typeof row.description === "string"
              ? [{ version: Number(row.version), description: row.description.slice(0, 256) }] : [];
          }) : [],
          actions: Array.isArray(item.businessActions) ? item.businessActions.slice(0, 64).flatMap(action => {
            if (!action || typeof action !== "object" || Array.isArray(action)) return [];
            const row = action as Record<string, unknown>;
            return typeof row.id === "string" ? [row.id.slice(0, 96)] : [];
          }) : [],
          toolNames: Array.isArray(item.toolNames) ? item.toolNames.slice(0, 128).filter((name): name is string => typeof name === "string").map(name => name.slice(0, 96)) : [] })),
        legacyGadgets: Array.isArray(root.gadgets) ? root.gadgets.slice(0, 64).flatMap(gadget => {
          if (!gadget || typeof gadget !== "object" || Array.isArray(gadget)) return [];
          const row = gadget as Record<string, unknown>;
          if (typeof row.id !== "string") return [];
          const migrations = Array.isArray(row.migrations) ? row.migrations.slice(0, 128).flatMap(migration => {
            if (!migration || typeof migration !== "object" || Array.isArray(migration)) return [];
            const item = migration as Record<string, unknown>;
            return Number.isSafeInteger(item.version) && Number(item.version) > 0 && typeof item.description === "string"
              ? [{ version: Number(item.version), description: item.description.slice(0, 256) }] : [];
          }) : [];
          const actions = Array.isArray(row.businessActions) ? row.businessActions.slice(0, 64).flatMap(action => {
            if (!action || typeof action !== "object" || Array.isArray(action)) return [];
            const item = action as Record<string, unknown>;
            return typeof item.id === "string" ? [item.id.slice(0, 96)] : [];
          }) : [];
          return [{ id: row.id.slice(0, 96), scope: typeof row.scope === "string" ? row.scope : "scope missing",
            hasSchema: typeof row.defaultSchemaSql === "string", migrations, actions }];
        }) : [],
        roles: roles.map(role => ({ id: typeof role.id === "string" ? role.id : "unnamed role", principal: typeof role.principal === "string" ? role.principal : "principal missing",
          invocation: typeof role.invocation === "string" ? role.invocation : "invocation missing", execution: typeof role.execution === "string" ? role.execution : "execution missing",
          parts: Array.isArray(role.primitiveIds) ? role.primitiveIds.filter((id): id is string => typeof id === "string") : [],
          grants: primitives.filter(part => part.kind === "workflow" && Array.isArray(role.primitiveIds) && role.primitiveIds.includes(part.id))
            .flatMap(part => Array.isArray(part.toolNames) ? part.toolNames.filter((name): name is string => typeof name === "string") : []) })),
        connections: connections.map(item => `${typeof item.id === "string" ? item.id : "connection"} · ${typeof item.provider === "string" ? item.provider : "provider missing"}${item.required === true ? " · required" : " · optional"}`),
        knowledge: knowledge.map(item => `${typeof item.id === "string" ? item.id : "collection"} · ${typeof item.access === "string" ? item.access : "access missing"}`),
        resourceRequirements: resourcePreview.requirements,
        resourceRequirementsInvalid: resourcePreview.invalid,
        resourceCostDisclosure: extensionResourceCostDisclosure(),
      };
    } catch { return { error: "Manifest JSON is incomplete or invalid." }; }
  }, [canvasManifestDraft]);

  React.useEffect(() => {
    if (!projectId || !canManage) { setExtensionInstallations([]); setOtherProjectInstallations([]); setSettingsOnlyInstallations([]); setPublisherKeys([]); setPublisherRevocations({}); setProviderRevocations([]); setExtensionLoadError(null); setExtensionsLoading(false); return; }
    let cancelled = false;
    setExtensionInstallations([]); setOtherProjectInstallations([]); setSettingsOnlyInstallations([]);
    setExtensionsLoading(true);
    setExtensionLoadError(null);
    Promise.all([listChannelExtensionInstallations(spaceId, projectId, session), listContainerInstallations(spaceId, session, projectId, true), listExtensionPublisherKeys(spaceId, session), listExtensionProviderRevocations(spaceId, projectId, session)])
      .then(([items, installed, publishers, revocations]) => {
        if (cancelled) return;
        setExtensionInstallations(items);
        setProviderRevocations(revocations);
        setPublisherKeys(publishers.publishers);
        setPublisherRevocations({});
        const revokedKeys = publishers.publishers.filter(key => key.status === "revoked").slice(0, 50);
        void Promise.all(revokedKeys.map(async (key): Promise<[string, ExtensionPublisherRevocationReceipt] | null> => {
          try { return [key.key_id, await getExtensionPublisherRevocation(spaceId, session, key.key_id)]; }
          catch { return null; }
        })).then(receipts => {
          if (!cancelled) setPublisherRevocations(Object.fromEntries(receipts.filter((item): item is [string, ExtensionPublisherRevocationReceipt] => item !== null)));
        });
        const channelInstances = new Set(items.map(item => item.instance_id));
        setOtherProjectInstallations(installed.installations.filter(item => item.instance.project_id === projectId
          && ["active", "disabled", "staging"].includes(item.instance.status) && !!item.instance.instance_id && !channelInstances.has(item.instance.instance_id)));
        setSettingsOnlyInstallations(installed.installations.filter(item => {
          const { instance, manifest } = item;
          const capabilities = new Set(manifest.capabilityRequirements ?? []);
          const permissions = new Set(manifest.declaredPermissions ?? []);
          const hasCanvasDashboard = manifest.bundle?.primitives?.some(primitive => primitive.kind === "canvas") ?? false;
          return instance.project_id === projectId && (instance.scope === "PROJECT_BOUND" || instance.scope === "PROJECT_SHARED")
            && instance.status === "active" && Boolean(instance.instance_id) && Boolean(manifest.settingsSchema) && !hasCanvasDashboard
            && capabilities.has("extension.settings.read") && permissions.has("extension.settings.read");
        }));
      })
      .catch((err) => { if (!cancelled) { setExtensionInstallations([]); setOtherProjectInstallations([]); setSettingsOnlyInstallations([]); setPublisherKeys([]); setExtensionLoadError(err instanceof Error ? err.message : "Couldn't load project extensions."); } })
      .finally(() => { if (!cancelled) setExtensionsLoading(false); });
    return () => { cancelled = true; };
  }, [spaceId, projectId, session, canManage]);

  React.useEffect(() => {
    if (!projectId || !canManage) { setRuntimeCatalogue([]); setRuntimeSlotLimit(null); setRuntimeCatalogueError(null); return; }
    let cancelled = false;
    listRuntimeCatalogue(spaceId, session, projectId).then(result => { if (!cancelled) { setRuntimeCatalogue(result.images); setRuntimeSlotLimit(result.installed_slots_per_workspace); setRuntimeCatalogueError(null); } })
      .catch(error => { if (!cancelled) { setRuntimeCatalogue([]); setRuntimeSlotLimit(null); setRuntimeCatalogueError(error instanceof Error ? error.message : "Runtime catalogue is unavailable."); } });
    return () => { cancelled = true; };
  }, [spaceId, projectId, session, canManage]);

  const byId = new Map(channels.map((c) => [c.channel, c]));

  React.useEffect(() => {
    let cancelled = false;
    setMediaCapabilities(null);
    setMediaCapabilitiesError(false);
    getChannelMediaCapabilities(spaceId, session)
      .then(value => { if (!cancelled) setMediaCapabilities(value); })
      .catch(() => { if (!cancelled) setMediaCapabilitiesError(true); });
    return () => { cancelled = true; };
  }, [spaceId, session]);

  async function startPair(channel: ChannelId) {
    setBusy(true);
    setError(null);
    setPairing(null);
    setAdvanced(null);
    setOpen(channel);
    try {
      const res = await pairAssistantChannel(spaceId, session, channel, projectId ?? undefined);
      setPairing(res);
      // A redirect flow finishes in a browser tab, so send them there directly rather than making
      // them scan a code on the same screen they're already looking at.
      if (res.mode === "redirect") window.location.href = res.pair_url;
    } catch (err) {
      // The honest failure here is "we haven't set this channel up yet" — say that, and leave the
      // advanced path visible rather than pretending nothing is possible.
      setError(err instanceof Error ? err.message : "Couldn't start connecting just now.");
      setAdvanced(channel);
    } finally {
      setBusy(false);
    }
  }

  async function act(channel: ChannelId, action: "connect" | "disconnect" | "enable") {
    setBusy(true);
    setError(null);
    try {
      const res = await updateAssistantChannel(spaceId, session, {
        action,
        channel,
        ...(action === "connect" && projectId ? { project_id: projectId } : {}),
        ...(action === "connect" ? { secret } : {}),
        ...(action === "connect" && channel === "whatsapp" && mediaAccessToken.trim() ? { media_access_token: mediaAccessToken.trim() } : {}),
        ...(action === "connect" && channel === "whatsapp" && whatsappPhoneNumberId.trim() && whatsappAccessToken.trim()
          ? { whatsapp_phone_number_id: whatsappPhoneNumberId.trim(), whatsapp_access_token: whatsappAccessToken.trim() } : {}),
      });
      if (action === "connect") {
        setSecret("");
        setMediaAccessToken("");
        setWhatsappAccessToken("");
        setAdvanced(null);
        setOpen(null);
        if (res.webhook_url) setWebhookUrl({ channel, url: res.webhook_url });
      }
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't do that just now.");
    } finally {
      setBusy(false);
    }
  }

  async function runCustomerExtensionSimulation(instanceId: string) {
    if (!projectId || !customerTestMessage.trim() || customerTestBusy) return;
    setCustomerTestBusy(true);
    setCustomerTestError(null);
    setCustomerTestResult(null);
    try {
      setCustomerTestResult(await simulateAssistantChannelExtension(spaceId, session, {
        project_id: projectId, extension_instance_id: instanceId, test_message: customerTestMessage.trim(),
      }));
    } catch (err) {
      setCustomerTestError(err instanceof Error ? err.message : "Customer extension simulation failed.");
    } finally {
      setCustomerTestBusy(false);
    }
  }

  async function setChannelModel(channel: ChannelId, model: string) {
    setBusy(true); setError(null);
    try {
      await updateAssistantChannel(spaceId, session, { action: "set_model", channel, model_override: model || null });
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't change this channel's model.");
    } finally { setBusy(false); }
  }

  async function bindExtension(channel: ChannelId, instanceId: string) {
    if (!projectId) return;
    setBusy(true); setError(null);
    setCustomerTestResult(null); setCustomerTestError(null);
    try {
      await updateAssistantChannel(spaceId, session, {
        action: instanceId ? "bind_extension" : "unbind_extension",
        channel, project_id: projectId, ...(instanceId ? { extension_instance_id: instanceId } : {}),
      });
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't bind this channel handler.");
    } finally { setBusy(false); }
  }

  async function installChannelExtension(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const requestsAttachmentRead = declaredChannelAttachmentModes(installManifestDraft).size > 0;
    if (!projectId || installingExtension || !installManifestDraft.trim() || (requestsAttachmentRead && !attachmentAccessApproved)) return;
    setInstallingExtension(true); setError(null); setExtensionNotice(null);
    try {
      const manifest = JSON.parse(installManifestDraft) as unknown;
      const handlerSources = installSourcesDraft.trim()
        ? JSON.parse(installSourcesDraft) as Record<string, string>
        : undefined;
      const candidate = manifest && typeof manifest === "object" ? manifest as { id?: string; declaredPermissions?: string[]; capabilityRequirements?: string[] } : {};
      const current = extensionInstallations.find(item => item.extension_id === candidate.id && item.scope === installScope && (item.instance_key ?? "default") === "default");
      const permissionExpansionApproved = confirmExtensionAuthorityExpansion(current, candidate);
      if (permissionExpansionApproved === null) return;
      const installed = await installProjectChannelExtension(spaceId, projectId, session, manifest, installScope, handlerSources, confirmUpgrade, permissionExpansionApproved, attachmentAccessApproved);
      if (!installed.installed) throw new Error(installed.message ?? installed.error_code ?? "Channel package installation failed");
      const updated = await listChannelExtensionInstallations(spaceId, projectId, session);
      setExtensionInstallations(updated);
      setInstallManifestDraft(""); setInstallSourcesDraft(""); setConfirmUpgrade(false); setAttachmentAccessApproved(false); setInstallDialogOpen(false);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't install this channel package.");
    } finally { setInstallingExtension(false); }
  }

  async function installCanvasBundle(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!projectId || installingExtension || !canvasManifestDraft.trim() || !canvasInstallConfirmed || !canvasPublisherKeyId || !canvasPublisherSignature.trim()) return;
    setInstallingExtension(true); setError(null); setExtensionNotice(null);
    try {
      const manifest = JSON.parse(canvasManifestDraft) as unknown;
      const artifacts = JSON.parse(canvasArtifactsDraft) as Record<string, string>;
      const candidate = manifest && typeof manifest === "object" ? manifest as { id?: string; declaredPermissions?: string[]; capabilityRequirements?: string[] } : {};
      const current = otherProjectInstallations.find(item => item.instance.extension_id === candidate.id && item.instance.scope === "PROJECT_BOUND"
        && (item.instance.instance_key ?? "default") === canvasInstanceKey.trim());
      const permissionExpansionApproved = confirmExtensionAuthorityExpansion(current ? { permissions: current.manifest.declaredPermissions ?? [], capabilities: current.manifest.capabilityRequirements ?? [] } : undefined, candidate);
      if (permissionExpansionApproved === null) return;
      let updateReviewToken: string | undefined;
      let updateReviewRequestId: string | undefined;
      if (confirmUpgrade) {
        const currentInstance = current?.instance;
        if (!currentInstance?.instance_id || currentInstance.status !== "disabled" || !currentInstance.generation
          || !currentInstance.release_version || !currentInstance.manifest_sha256)
          throw new Error("Pause the current installation, wait for admitted work to drain, then review this version-only update.");
        const review = await reviewProjectExtensionUpdate(spaceId, projectId, currentInstance.instance_id, {
          candidateVersion: String((manifest as { bundle?: { version?: unknown } })?.bundle?.version ?? ""),
          expectedGeneration: currentInstance.generation, expectedCurrentVersion: currentInstance.release_version,
          expectedManifestSha256: currentInstance.manifest_sha256,
        }, session);
        if (!review.apply_supported || !review.update_review_token || (review.update_review_expires_at ?? 0) <= Date.now())
          throw new Error(review.apply_block_reason ?? "This update requires a separate owner review contract.");
        if (review.gadget_migrations?.length && !window.confirm([
          "This reviewed update applies append-only SQL migrations to the selected Project Gadget.",
          ...review.gadget_migrations.flatMap(gadget => gadget.migrations.map(migration =>
            `${gadget.id} v${migration.version}: ${migration.description}\n${migration.up}`)),
          "These additive schema changes remain if you later roll back the package version. Apply them?",
        ].join("\n\n"))) return;
        updateReviewToken = review.update_review_token;
        updateReviewRequestId = review.update_review_request_id;
      }
      const installed = await installProjectCanvasExtension(spaceId, projectId, session, manifest, artifacts, confirmUpgrade, canvasInstanceKey.trim(), { key_id: canvasPublisherKeyId, signature: canvasPublisherSignature.trim() }, permissionExpansionApproved, canvasInstallConfirmed, updateReviewToken);
      if (!installed.installed) throw new Error(installed.message ?? installed.error_code ?? "Canvas/Gadget package installation failed");
      if (updateReviewRequestId && installed.installationId) {
        const receipt = await getProjectExtensionUpdateReceipt(spaceId, projectId, installed.installationId, updateReviewRequestId, session);
        setExtensionNotice(receipt.status === "active" ? `Update ${receipt.from_version} → ${receipt.to_version} is active (receipt ${receipt.request_id}).`
          : `Update receipt ${receipt.request_id} is ${receipt.status}; check its status before retrying.`);
      }
      if (installed.canvas_mount_warning) setExtensionNotice(installed.canvas_mount_warning);
      const [channels, all] = await Promise.all([listChannelExtensionInstallations(spaceId, projectId, session), listContainerInstallations(spaceId, session, projectId, true)]);
      setExtensionInstallations(channels);
      const channelInstances = new Set(channels.map(item => item.instance_id));
      setOtherProjectInstallations(all.installations.filter(item => item.instance.project_id === projectId
        && ["active", "disabled", "staging"].includes(item.instance.status) && !!item.instance.instance_id && !channelInstances.has(item.instance.instance_id)));
      setCanvasManifestDraft(""); setCanvasArtifactsDraft(""); setCanvasPublisherSignature(""); setCanvasInstallConfirmed(false); setConfirmUpgrade(false); setCanvasInstanceKey("default");
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't install this Canvas/Gadget package.");
    } finally { setInstallingExtension(false); }
  }

  async function registerPublisherKey(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!newPublisherId.trim() || !newPublisherPublicKey.trim()) return;
    setBusy(true); setError(null);
    try {
      await registerExtensionPublisherKey(spaceId, session, newPublisherId.trim(), newPublisherPublicKey.trim());
      const result = await listExtensionPublisherKeys(spaceId, session);
      setPublisherKeys(result.publishers);
      setNewPublisherPublicKey("");
    } catch (err) { setError(err instanceof Error ? err.message : "Couldn't trust this publisher key."); }
    finally { setBusy(false); }
  }

  async function revokePublisherKey(keyId: string) {
    if (busy || !window.confirm("Revoke this publisher key? New installs and work will be denied. Work already admitted may finish.")) return;
    setBusy(true); setError(null); setPublisherNotice(null);
    try {
      const receipt = await revokeExtensionPublisherKey(spaceId, session, keyId);
      const result = await listExtensionPublisherKeys(spaceId, session);
      setPublisherKeys(result.publishers);
      if (canvasPublisherKeyId === keyId) { setCanvasPublisherKeyId(""); setCanvasPublisherSignature(""); }
      setPublisherRevocations(previous => ({ ...previous, [keyId]: { status: receipt.state,
        active_work_count: receipt.active_work_count, updated_at: receipt.revoked_at } }));
      setPublisherNotice(receipt.state === "draining"
        ? `Publisher revoked. New work is denied; ${receipt.active_work_count} already admitted operation(s) may finish.`
        : "Publisher revoked. New work is denied and no admitted operations remain.");
    } catch (err) { setError(err instanceof Error ? err.message : "Couldn't revoke this publisher key."); }
    finally { setBusy(false); }
  }

  async function refreshPublisherRevocation(keyId: string) {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const receipt = await getExtensionPublisherRevocation(spaceId, session, keyId);
      setPublisherRevocations(previous => ({ ...previous, [keyId]: receipt }));
      setPublisherNotice(receipt.status === "draining"
        ? `Publisher revocation is draining; ${receipt.active_work_count} already admitted operation(s) may finish.`
        : "Publisher revocation is drained. No admitted operations remain.");
    } catch (err) { setError(err instanceof Error ? err.message : "Couldn't refresh publisher revocation status."); }
    finally { setBusy(false); }
  }

  async function retryPublisherRevocation(keyId: string) {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const receipt = await revokeExtensionPublisherKey(spaceId, session, keyId);
      setPublisherRevocations(previous => ({ ...previous, [keyId]: { status: receipt.state,
        active_work_count: receipt.active_work_count, updated_at: receipt.revoked_at } }));
      const result = await listExtensionPublisherKeys(spaceId, session);
      setPublisherKeys(result.publishers);
      setPublisherNotice(receipt.state === "draining"
        ? `Revocation synchronized; ${receipt.active_work_count} already admitted operation(s) may finish.`
        : "Revocation synchronized. No admitted operations remain.");
    } catch (err) { setError(err instanceof Error ? err.message : "Couldn't retry publisher revocation."); }
    finally { setBusy(false); }
  }

  async function uninstallChannelExtension(instanceId: string) {
    if (!projectId || removingExtension || !window.confirm("Uninstall this extension instance? Local channel access and saved conversation state will be removed. External provider cleanup can remain pending; some providers require manual token revocation.")) return;
    setRemovingExtension(instanceId); setError(null);
    try {
      await removeChannelExtension(spaceId, projectId, instanceId, session);
      const [channels, installed, revocations] = await Promise.all([listChannelExtensionInstallations(spaceId, projectId, session), listContainerInstallations(spaceId, session, projectId, true), listExtensionProviderRevocations(spaceId, projectId, session)]);
      setExtensionInstallations(channels);
      setProviderRevocations(revocations);
      const channelInstances = new Set(channels.map(item => item.instance_id));
      setOtherProjectInstallations(installed.installations.filter(item => item.instance.project_id === projectId
        && ["active", "disabled", "staging"].includes(item.instance.status) && !!item.instance.instance_id && !channelInstances.has(item.instance.instance_id)));
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't uninstall this channel handler.");
      try { setProviderRevocations(await listExtensionProviderRevocations(spaceId, projectId, session)); } catch { /* retain the last visible receipt state */ }
    }
    finally { setRemovingExtension(null); }
  }

  async function refreshProviderRevocations() {
    if (!projectId) return;
    try { setProviderRevocations(await listExtensionProviderRevocations(spaceId, projectId, session)); }
    catch { setError("Provider cleanup status could not be refreshed."); }
  }

  async function retryProviderRevocation(outcome: ExtensionProviderRevocationOutcome) {
    if (!projectId || retryingProviderRevocation) return;
    const key = outcome.operation_id;
    setRetryingProviderRevocation(key); setError(null);
    try {
      const result = await retryExtensionProviderRevocation(spaceId, projectId, outcome.operation_id, session);
      setProviderRevocations(previous => previous.map(item => item.operation_id === outcome.operation_id ? result.outcome : item));
    } catch (err) { setError(err instanceof Error ? err.message : "Provider cleanup status is unavailable."); }
    finally { setRetryingProviderRevocation(null); }
  }

  async function changeProjectExtensionLifecycle(instanceId: string, enabled: boolean) {
    if (!projectId || changingExtension) return;
    const installation = extensionInstallations.find(item => item.instance_id === instanceId);
    const instance = otherProjectInstallations.find(item => item.instance.instance_id === instanceId);
    const label = installation?.name ?? instance?.manifest.id ?? "this extension";
    if (!enabled && !window.confirm(`Pause ${label}? New invocations will stop. Running work may finish; saved data and grants will be retained.`)) return;
    setChangingExtension(instanceId); setError(null);
    try {
      await setProjectExtensionEnabled(spaceId, projectId, instanceId, session, enabled);
      const [channels, all] = await Promise.all([listChannelExtensionInstallations(spaceId, projectId, session), listContainerInstallations(spaceId, session, projectId, true)]);
      setExtensionInstallations(channels);
      const channelInstances = new Set(channels.map(item => item.instance_id));
      setOtherProjectInstallations(all.installations.filter(item => item.instance.project_id === projectId && ["active", "disabled", "staging"].includes(item.instance.status) && !!item.instance.instance_id && !channelInstances.has(item.instance.instance_id)));
      onChanged();
    } catch (err) { setError(err instanceof Error ? err.message : "Couldn't update extension status."); }
    finally { setChangingExtension(null); }
  }

  async function recoverProjectExtensionUpdate(instanceId: string) {
    if (!projectId || recoveringProjectUpdate) return;
    setRecoveringProjectUpdate(instanceId); setError(null);
    try {
      const result = await recoverStagedProjectExtensionUpdate(spaceId, projectId, instanceId, session);
      if (!result.installed) throw new Error(result.message ?? result.error_code ?? "The staged update could not be resumed.");
      const [channels, all] = await Promise.all([listChannelExtensionInstallations(spaceId, projectId, session), listContainerInstallations(spaceId, session, projectId, true)]);
      setExtensionInstallations(channels);
      const channelInstances = new Set(channels.map(item => item.instance_id));
      setOtherProjectInstallations(all.installations.filter(item => item.instance.project_id === projectId && ["active", "disabled", "staging"].includes(item.instance.status) && !!item.instance.instance_id && !channelInstances.has(item.instance.instance_id)));
      setExtensionNotice("The same staged Project update resumed. Its request ID and publisher signature were revalidated.");
      onChanged();
    } catch (err) { setError(err instanceof Error ? err.message : "Couldn't recover this staged Project update."); }
    finally { setRecoveringProjectUpdate(null); }
  }

  async function installProjectRuntime(imageId: string) {
    if (!projectId || installingRuntime) return;
    const image = runtimeCatalogue.find(item => item.id === imageId);
    const runtime = image?.install_manifest?.containers?.[0];
    if (!image?.available || image.plan_available === false || !runtime) return;
    if (!window.confirm(`Install ${image.name} for this project? It will run with ${runtime.resources.cpuCores} CPU cores and ${runtime.resources.memoryMb} MiB memory. The deployment and subscription plan will be checked again by Naelao.`)) return;
    setInstallingRuntime(imageId); setError(null);
    try {
      const result = await installRuntime(spaceId, session, imageId, { scope: "PROJECT_SHARED", projectId });
      if (result.status === "promotion_confirmation_required") throw new Error(result.warning ?? "This runtime is already installed in another scope. Install it from the Space runtime settings.");
      const all = await listContainerInstallations(spaceId, session, projectId, true);
      const channelInstances = new Set(extensionInstallations.map(item => item.instance_id));
      setOtherProjectInstallations(all.installations.filter(item => item.instance.project_id === projectId
        && ["active", "disabled", "staging"].includes(item.instance.status) && !!item.instance.instance_id && !channelInstances.has(item.instance.instance_id)));
      onChanged();
    } catch (err) { setError(err instanceof Error ? err.message : "Runtime installation was rejected."); }
    finally { setInstallingRuntime(null); }
  }

  return (
    <div>
      {extensionLoadError && <div role="alert" style={{ marginBottom: 10, color: "var(--danger, #b42318)", fontSize: 12 }}>{extensionLoadError}</div>}
      {extensionNotice && <div role="status" style={{ marginBottom: 10, color: "var(--text2)", fontSize: 12 }}>{extensionNotice}</div>}
      {projectId && canManage && <details style={{ marginBottom: 12, padding: 12, border: "1px solid var(--border)", borderRadius: 8 }}>
        <summary style={{ cursor: "pointer", fontSize: 12, fontWeight: 600 }}>Install an approved project runtime</summary>
        <p style={{ fontSize: 11.5, color: "var(--text3)", margin: "8px 0" }}>Only deployment-approved images are installable. Naelao checks your current plan before installation and again before execution. A capability listed by a template does not mean its runtime is installed.</p>
        {runtimeSlotLimit !== null && <p style={{ fontSize: 11.5, color: "var(--text3)" }}>Runtime slots used: {otherProjectInstallations.reduce((total, item) => total + (item.manifest.containers?.length ?? 0), 0)} / {runtimeSlotLimit} for this project. Paused runtimes retain their slots; uninstall one to free capacity.</p>}
        {runtimeCatalogueError && <p role="alert" style={{ color: "var(--danger, #b42318)", fontSize: 11.5 }}>{runtimeCatalogueError}</p>}
        {!runtimeCatalogueError && runtimeCatalogue.filter(image => image.available).length === 0 && <p style={{ fontSize: 11.5, color: "var(--text3)" }}>No approved runtimes are deployed for installation in this environment.</p>}
        {runtimeCatalogue.filter(image => image.available).map(image => {
          const runtime = image.install_manifest?.containers?.[0];
          const installed = otherProjectInstallations.some(item => item.instance.extension_id === image.install_manifest?.id && item.instance.status === "active");
          const planBlocked = image.plan_available === false;
          return <div key={image.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: "8px 0", borderTop: "1px solid var(--border)", fontSize: 11.5 }}>
            <span><strong>{image.name}</strong> · {runtime ? `${runtime.resources.cpuCores} CPU · ${runtime.resources.memoryMb} MiB` : "runtime requirements unavailable"}{planBlocked ? ` · unavailable on this plan (${image.plan_reason ?? "plan limit"})` : ""}</span>
            <button type="button" className="btn-ghost" disabled={!!installingRuntime || installed || planBlocked || !runtime} onClick={() => void installProjectRuntime(image.id)}>{installed ? "Installed" : installingRuntime === image.id ? "Installing…" : "Install"}</button>
          </div>;
        })}
      </details>}
      {projectId && canManage && <details open={installDialogOpen} onToggle={event => setInstallDialogOpen(event.currentTarget.open)} style={{ marginBottom: 12, padding: 12, border: "1px solid var(--border)", borderRadius: 8 }}>
        <summary style={{ cursor: "pointer", fontSize: 12, fontWeight: 600 }}>Install a channel extension package</summary>
        <p style={{ fontSize: 11.5, color: "var(--text3)", margin: "8px 0" }}>
          Paste a versioned channel-only manifest and, optionally, its handler source files as a JSON path-to-source map. Uploaded handlers are stored as immutable package source, separate from the general Skill Library. This installer does not accept Canvas, Gadget, member tools, or provider secrets. Connect the provider below, then bind the installed extension.
        </p>
        <form onSubmit={installChannelExtension} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <label style={{ fontSize: 11.5, color: "var(--text2)" }}>Installation scope
            <select value={installScope} onChange={event => setInstallScope(event.target.value as "PROJECT_BOUND" | "PROJECT_SHARED")} style={{ display: "block", marginTop: 4, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 7, padding: "6px 8px" }}>
              <option value="PROJECT_BOUND">This project</option>
              <option value="PROJECT_SHARED">Shared across project members</option>
            </select>
          </label>
          <label style={{ fontSize: 11.5, color: "var(--text2)" }} htmlFor="channel-extension-manifest">Install manifest JSON</label>
          <textarea id="channel-extension-manifest" value={installManifestDraft} onChange={event => { setInstallManifestDraft(event.target.value); setAttachmentAccessApproved(false); }} rows={8} spellCheck={false}
            placeholder={'{\n  "id": "ext_student_helper",\n  "bundle": { "kind": "extension_bundle", "...": "..." }\n}'}
            style={{ width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "monospace", fontSize: 11, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 7, padding: 8 }} />
          <label style={{ fontSize: 11.5, color: "var(--text2)" }} htmlFor="channel-extension-sources">Handler source files (optional JSON map)</label>
          <textarea id="channel-extension-sources" value={installSourcesDraft} onChange={event => setInstallSourcesDraft(event.target.value)} rows={8} spellCheck={false}
            placeholder={'{\n  "./student-answer.ts": "export async function run(args, ctx) { ... }"\n}'}
            style={{ width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "monospace", fontSize: 11, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 7, padding: 8 }} />
          {declaredChannelAttachmentModes(installManifestDraft).size > 0 && <div style={{ border: "1px solid var(--border)", borderRadius: 7, padding: 8, fontSize: 11.5 }}>
            <strong>Attachment access requested by this package</strong>
            {declaredChannelAttachmentModes(installManifestDraft).has("read_text") && <p style={{ margin: "5px 0" }}>Text access can return untrusted text extracted from supported files attached to the exact inbound message, up to 3 files and 2 MiB total. Provider URLs and storage keys are never exposed.</p>}
            {declaredChannelAttachmentModes(installManifestDraft).has("read_image") && <p style={{ margin: "5px 0" }}>Image access sends untrusted PNG, JPEG or WebP bytes from the exact inbound message to this installed handler, up to 1 image and 480 KiB. The handler can read the image content. Provider URLs and storage keys are never exposed.</p>}
            <label style={{ display: "flex", gap: 7, alignItems: "flex-start" }}><input type="checkbox" checked={attachmentAccessApproved} onChange={event => setAttachmentAccessApproved(event.target.checked)} />I approve the attachment access described above for this package.</label>
          </div>}
          <label style={{ display: "flex", gap: 7, alignItems: "center", fontSize: 11.5 }}><input type="checkbox" checked={confirmUpgrade} onChange={event => setConfirmUpgrade(event.target.checked)} />Approve a forward version upgrade for this extension ID</label>
          <div><button type="submit" className="btn-ghost" disabled={installingExtension || !installManifestDraft.trim() || (declaredChannelAttachmentModes(installManifestDraft).size > 0 && !attachmentAccessApproved)}>{installingExtension ? "Installing…" : "Validate and install"}</button></div>
        </form>
        <div style={{ marginTop: 14, borderTop: "1px solid var(--border)", paddingTop: 10 }}>
          <div style={{ fontSize: 11.5, fontWeight: 600, marginBottom: 6 }}>Installed project handlers</div>
          {extensionsLoading && <div role="status" style={{ fontSize: 11, color: "var(--text3)" }}>Loading installed handlers…</div>}
          {!extensionsLoading && extensionInstallations.length === 0 && <div style={{ fontSize: 11, color: "var(--text3)" }}>No channel handlers installed.</div>}
          {extensionInstallations.map(installation => <div key={installation.instance_id} style={{ padding: "7px 0", borderTop: "1px solid var(--border)" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <div style={{ fontSize: 11.5 }}>{installation.name} · {installation.scope === "PROJECT_SHARED" ? "shared" : "project"} · {installation.status === "active" ? "enabled" : "paused"}</div>
              <div style={{ display: "flex", gap: 5 }}>
              <button type="button" className="btn-ghost" style={{ fontSize: 11 }} disabled={!!changingExtension || !!removingExtension} onClick={() => void changeProjectExtensionLifecycle(installation.instance_id, installation.status !== "active")}>
                {changingExtension === installation.instance_id ? "Updating…" : installation.status === "active" ? "Pause" : "Resume"}
              </button>
              <button type="button" className="btn-ghost" style={{ fontSize: 11 }} disabled={!!removingExtension} onClick={() => void uninstallChannelExtension(installation.instance_id)}>
                {removingExtension === installation.instance_id ? "Uninstalling…" : "Uninstall"}
              </button>
              </div>
            </div>
            {installation.status === "disabled" && <div style={{ color: "var(--text3)", fontSize: 11 }}>New handler invocations are paused. Existing work may finish; data and grants are retained.</div>}
            {installation.channels.some(channel => channel.attachment_access?.mode === "read_text") && <div style={{ color: "var(--text3)", fontSize: 11 }}>This package may request untrusted host-extracted text from supported files on its exact inbound message, within the declared file and byte caps.</div>}
            {installation.channels.some(channel => channel.attachment_access?.mode === "read_image") && <div style={{ color: "var(--warning, #b54708)", fontSize: 11 }}>This package can read untrusted PNG, JPEG or WebP bytes from its exact inbound message, within the declared file and byte caps.</div>}
            {installation.status === "active" && <>{installation.connections?.map(connection => <ExtensionConnectionControls key={connection.id} spaceId={spaceId} projectId={projectId} session={session} installation={installation} connection={connection} canManage={canManage} onProviderRevocationsChanged={refreshProviderRevocations} />)}
            <ExtensionSessionControls spaceId={spaceId} projectId={projectId} session={session} installation={installation} />
            <ExtensionReleaseControls spaceId={spaceId} projectId={projectId} session={session} installation={installation} />
            <ExtensionInbox spaceId={spaceId} projectId={projectId} session={session} installation={installation} /></>}
          </div>)}
        </div>
      </details>}
      {projectId && canManage && providerRevocations.length > 0 && <details open style={{ marginBottom: 12, padding: 12, border: "1px solid var(--border)", borderRadius: 8 }}>
        <summary style={{ cursor: "pointer", fontSize: 12, fontWeight: 600 }}>Provider cleanup follow-up ({providerRevocations.length})</summary>
        <p style={{ fontSize: 11, color: "var(--text3)" }}>These receipts track provider cleanup and credential deletion after setup compensation, disconnect or uninstall. Failed setup never activates local routing. Pending outcomes retain their encrypted credentials for retry. Telegram webhook deletion and WhatsApp subscription removal do not invalidate provider tokens; those outcomes require manual token revocation.</p>
        {providerRevocations.map(outcome => {
          const key = outcome.operation_id;
          return <div key={key} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, padding: "7px 0", borderTop: "1px solid var(--border)", fontSize: 11.5 }}>
            <span>{outcome.operation_kind === "setup" ? "setup compensation · " : ""}{outcome.provider} · {outcome.status === "not_supported" ? `manual provider cleanup required (${outcome.last_error_code ?? outcome.action_code ?? "unsupported"})` : [outcome.action_code, outcome.last_error_code].filter(Boolean).join(" · ") || "provider cleanup pending"} · {outcome.attempt_count} attempt(s)</span>
            {outcome.status === "pending" && <button type="button" className="btn-ghost" disabled={!!retryingProviderRevocation} onClick={() => void retryProviderRevocation(outcome)}>
              {retryingProviderRevocation === key ? "Retrying…" : "Retry provider cleanup"}
            </button>}
          </div>;
        })}
      </details>}
      {projectId && canManage && <details style={{ marginBottom: 12, padding: 12, border: "1px solid var(--border)", borderRadius: 8 }}>
        <summary style={{ cursor: "pointer", fontSize: 12, fontWeight: 600 }}>Install a project Canvas/Gadget extension</summary>
        <p style={{ fontSize: 11.5, color: "var(--text3)", margin: "8px 0" }}>This release can combine CanvasMount HTML, project-bound Gadget databases, external channel handlers, and Durable Workflow worker steps under one versioned extension ID. Canvas parts appear in the project Canvas selector and keep their own installed-instance scope. Channel handlers receive only the restricted external channel context. Workflow steps can call only the operation names declared in the bundle and enabled for the acting user by the host. Provider credentials are not package-bound here; connect channels through the existing provider controls. Review the manifest and every artifact before installing.</p>
        <section aria-label="Trusted extension publishers" style={{ margin: "10px 0", padding: 10, border: "1px solid var(--border)", borderRadius: 7 }}>
          <div style={{ fontSize: 11.5, fontWeight: 600 }}>Trusted publishers for this Space</div>
          <p style={{ fontSize: 11, color: "var(--text3)", margin: "4px 0 8px" }}>Register a publisher public key separately from its packages. Private signing keys stay with the publisher. Revocation blocks new work and disables its installations; already admitted work can finish.</p>
          {publisherNotice && <div role="status" style={{ color: "var(--text2)", fontSize: 11, marginBottom: 8 }}>{publisherNotice}</div>}
          <form onSubmit={registerPublisherKey} style={{ display: "grid", gap: 6, marginBottom: 8 }}>
            <input aria-label="Publisher ID" value={newPublisherId} onChange={event => setNewPublisherId(event.target.value)} pattern="pub_[a-z0-9_-]{1,48}" maxLength={52} required placeholder="pub_my_team" />
            <input aria-label="Publisher P-256 public key" value={newPublisherPublicKey} onChange={event => setNewPublisherPublicKey(event.target.value)} required placeholder="Base64url uncompressed P-256 public key" />
            <button type="submit" className="btn-ghost" disabled={busy || !newPublisherPublicKey.trim()}>{busy ? "Saving…" : "Trust publisher key"}</button>
          </form>
          {publisherKeys.map(key => <div key={key.key_id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, fontSize: 10.5, borderTop: "1px solid var(--border)", padding: "5px 0" }}>
            <span>{key.publisher_id} · {key.key_id.slice(0, 12)}… · {key.status}{key.status === "revoked" && publisherRevocations[key.key_id]
              ? ` · ${publisherRevocations[key.key_id]?.status}${publisherRevocations[key.key_id]?.status === "draining" ? ` (${publisherRevocations[key.key_id]?.active_work_count} active)` : ""}`
              : key.status === "revoked" ? " · drain status unavailable" : ""}</span>
            {key.status === "active" && <button type="button" className="btn-ghost" disabled={busy} onClick={() => void revokePublisherKey(key.key_id)}>Revoke</button>}
            {key.status === "revoked" && <button type="button" className="btn-ghost" disabled={busy}
              onClick={() => void (publisherRevocations[key.key_id] ? refreshPublisherRevocation(key.key_id) : retryPublisherRevocation(key.key_id))}>
              {publisherRevocations[key.key_id] ? "Refresh drain status" : "Retry revocation"}
            </button>}
          </div>)}
          {publisherKeys.length === 0 && <div style={{ fontSize: 10.5, color: "var(--text3)" }}>No trusted publisher keys.</div>}
        </section>
        <form onSubmit={installCanvasBundle} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <label style={{ fontSize: 11.5, color: "var(--text2)" }} htmlFor="canvas-extension-instance">Independent instance key
            <input id="canvas-extension-instance" value={canvasInstanceKey} onChange={event => setCanvasInstanceKey(event.target.value)} pattern="[a-z][a-z0-9_-]{1,31}" maxLength={32} required style={{ display: "block", marginTop: 4, width: "100%", boxSizing: "border-box", background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 7, padding: 7 }} />
          </label>
          <label style={{ fontSize: 11.5, color: "var(--text2)" }} htmlFor="canvas-extension-manifest">Composed bundle manifest</label>
          <textarea id="canvas-extension-manifest" value={canvasManifestDraft} onChange={event => setCanvasManifestDraft(event.target.value)} rows={10} spellCheck={false} placeholder={'{"id":"ext_trading_mentor","type":"extension","declaredPermissions":[],"capabilityRequirements":["extension.project_canvas"],"gadgets":[],"daemons":[],"commands":[],"bundle":{"schemaVersion":"1.0","kind":"extension_bundle","id":"ext_trading_mentor","version":"1.0.0","primitives":[{"schemaVersion":"1.0","kind":"canvas","id":"mentor_canvas","version":"1.0.0","permissions":[],"capabilityRequirements":[],"lifecycle":{},"layout":"CanvasMount","component":"./index.html","dynamicPage":false}]}}'} style={{ width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "monospace", fontSize: 11, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 7, padding: 8 }} />
          {bundlePreview && <section aria-label="Extension package map" style={{ border: "1px solid var(--border)", borderRadius: 7, padding: 9, fontSize: 11.5 }}>
            <div style={{ fontWeight: 650, marginBottom: 5 }}>Package map{("id" in bundlePreview) ? ` · ${bundlePreview.id} v${bundlePreview.version}` : ""}</div>
            {"error" in bundlePreview ? <div role="status" style={{ color: "var(--text3)" }}>{bundlePreview.error}</div> : <>
              <div style={{ display: "grid", gap: 3 }}>{bundlePreview.primitives.map((part, index) => <div key={`${part.id}-${index}`}>
                Part <code>{part.id}</code> · {part.kind}{part.detail ? ` · ${part.detail}` : ""}{part.scope ? ` · scope ${part.scope}` : ""}
                {part.hasSchema && " · schema declared"}{part.migrations.length > 0 && ` · migrations: ${part.migrations.map(migration => `v${migration.version} ${migration.description}`).join("; ")}`}
                {part.actions.length > 0 && ` · business actions: ${part.actions.join(", ")}`}{part.toolNames.length > 0 && ` · workflow tools: ${part.toolNames.join(", ")}`}
              </div>)}</div>
              {bundlePreview.legacyGadgets.length > 0 && <div style={{ marginTop: 7 }}><strong>Legacy Gadget declarations</strong>{bundlePreview.legacyGadgets.map(gadget => <div key={gadget.id}>
                <code>{gadget.id}</code> · {gadget.scope}{gadget.hasSchema && " · schema declared"}{gadget.migrations.length > 0 && ` · migrations: ${gadget.migrations.map(migration => `v${migration.version} ${migration.description}`).join("; ")}`}
                {gadget.actions.length > 0 && ` · business actions: ${gadget.actions.join(", ")}`}
              </div>)}</div>}
              {bundlePreview.roles.length > 0 && <div style={{ marginTop: 7 }}><strong>Worker bindings</strong>{bundlePreview.roles.map((role, index) => <div key={`${role.id}-${index}`} style={{ marginTop: 2 }}><code>{role.id}</code> · {role.principal} · {role.invocation} on {role.execution} · parts: {role.parts.join(", ") || "none"}{role.grants.length ? ` · declared operations: ${role.grants.join(", ")}` : ""}</div>)}</div>}
              {bundlePreview.connections.length > 0 && <div style={{ marginTop: 7 }}><strong>Host connections</strong>{bundlePreview.connections.map((item, index) => <div key={`${item}-${index}`}>{item}</div>)}</div>}
              {bundlePreview.knowledge.length > 0 && <div style={{ marginTop: 7 }}><strong>Knowledge grants</strong>{bundlePreview.knowledge.map((item, index) => <div key={`${item}-${index}`}>{item}</div>)}</div>}
              {bundlePreview.resourceRequirementsInvalid && <div role="alert" style={{ marginTop: 7, color: "var(--danger, #b42318)" }}>Resource declarations are malformed and cannot be reviewed from this preview.</div>}
              {bundlePreview.resourceRequirements.length > 0 && <div style={{ marginTop: 7 }}><strong>Requested host resources (not granted)</strong>
                {bundlePreview.resourceRequirements.map((requirement, index) => <div key={`${requirement.id}-${index}`} style={{ marginTop: 3 }}>
                  <code>{requirement.id}</code> · {requirement.kind} · {requirement.scope} · {requirement.operations.map(operation => `${operation.id} (${operation.meteringUnit})`).join(", ")}
                  {requirement.targets.length ? ` · ${requirement.targets.join(" · ")}` : ""} · limits {requirement.limits.requestsPerMinute}/min, {requirement.limits.maxConcurrent} concurrent, {requirement.limits.maxBytesPerOperation} bytes/operation
                </div>)}
                <div style={{ marginTop: 4, color: "var(--text3)" }}>Declarations are not grants or runtime availability. Owner approval and host capability checks are separate.</div>
                <div role="note" style={{ marginTop: 4, color: "var(--text3)" }}>Cost estimate: {bundlePreview.resourceCostDisclosure.status}. {bundlePreview.resourceCostDisclosure.reason} Review the configured installation budget after staging.</div>
              </div>}
              {canvasProvenance?.manifest === canvasManifestDraft && canvasProvenance.artifacts === canvasArtifactsDraft && <div style={{ marginTop: 7 }}><strong>Publisher source provenance</strong>
                <div>{canvasProvenance.sourceCount} source file(s) · {canvasProvenance.sourceBytes} UTF-8 bytes · signing payload SHA-256 <code>{canvasProvenance.digest}</code></div>
                <div style={{ color: "var(--text3)" }}>This fingerprints the canonical manifest and exact original source map used by the publisher signature. The host-generated runtime artifact digest is assigned after server validation and build.</div>
              </div>}
              <div style={{ marginTop: 7, color: "var(--text3)" }}>All listed parts share this extension ID and release version. Each installation key creates a separate instance. This preview summarizes declarations; server validation remains authoritative.</div>
            </>}
          </section>}
          <label style={{ fontSize: 11.5, color: "var(--text2)" }} htmlFor="canvas-extension-artifacts">HTML artifacts as JSON path-to-source map</label>
          <textarea id="canvas-extension-artifacts" value={canvasArtifactsDraft} onChange={event => setCanvasArtifactsDraft(event.target.value)} rows={8} spellCheck={false} placeholder={'{"./index.html":"<main>...</main>"}'} style={{ width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "monospace", fontSize: 11, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 7, padding: 8 }} />
          <label style={{ fontSize: 11.5, color: "var(--text2)" }} htmlFor="canvas-publisher-key">Publisher signing key
            <select id="canvas-publisher-key" value={canvasPublisherKeyId} onChange={event => { setCanvasPublisherKeyId(event.target.value); setCanvasPublisherSignature(""); }} required style={{ display: "block", width: "100%", marginTop: 4 }}>
              <option value="">Choose a trusted active key</option>
              {publisherKeys.filter(key => key.status === "active").map(key => <option key={key.key_id} value={key.key_id}>{key.publisher_id} · {key.key_id.slice(0, 12)}…</option>)}
            </select>
          </label>
          <label style={{ fontSize: 11.5, color: "var(--text2)" }} htmlFor="canvas-publisher-signature">Release signature (base64url)
            <input id="canvas-publisher-signature" value={canvasPublisherSignature} onChange={event => setCanvasPublisherSignature(event.target.value)} required placeholder="Sign the canonical manifest and original artifact map with @naelao/agent-sdk" />
          </label>
          <div style={{ fontSize: 10.5, color: "var(--text3)" }}>Create and retain your P-256 private key outside Naelao. Sign the host-canonical manifest and exact original path-to-source map, then paste the returned signature. Example: <code>const manifestJson = canonicalExtensionManifestForPublisher(manifest); const signed = await signExtensionPublisherRelease(signingInput); signed.signature</code>. These helpers are exported by <code>@naelao/agent-sdk</code>. Only the signature is sent to Naelao.</div>
          <label style={{ display: "flex", gap: 7, alignItems: "center", fontSize: 11.5 }}><input type="checkbox" checked={canvasInstallConfirmed} onChange={event => setCanvasInstallConfirmed(event.target.checked)} />I reviewed the bundle declarations, every artifact, each workflow toolNames grant, and any channel attachment access, including image bytes sent to the channel handler. Gadgets are project-bound; external channel handlers cannot access planner/member tools or credentials.</label>
          <label style={{ display: "flex", gap: 7, alignItems: "center", fontSize: 11.5 }}><input type="checkbox" checked={confirmUpgrade} onChange={event => setConfirmUpgrade(event.target.checked)} />Approve a forward version upgrade for this extension ID</label>
          <div><button type="submit" className="btn-ghost" disabled={installingExtension || !canvasManifestDraft.trim() || !canvasInstallConfirmed || !canvasPublisherKeyId || !canvasPublisherSignature.trim()}>{installingExtension ? "Installing…" : "Review and install Canvas bundle"}</button></div>
        </form>
      </details>}
      {projectId && canManage && otherProjectInstallations.length > 0 && <details style={{ marginBottom: 12, padding: 12, border: "1px solid var(--border)", borderRadius: 8 }}>
        <summary style={{ cursor: "pointer", fontSize: 12, fontWeight: 600 }}>Manage Canvas, Gadget, workflow, and resource grants ({otherProjectInstallations.length})</summary>
        {otherProjectInstallations.map(item => {
          const instanceId = item.instance.instance_id;
          const extensionId = item.instance.extension_id;
          if (!instanceId || !extensionId) return null;
          const storageApps = projectGadgetStorageApps(item, projectId);
          const statusLabel = projectExtensionSetupStatusLabel(item.instance.status, item.manifest.resourceRequirements);
          const releaseProvenance = projectInstalledExtensionReleaseProvenance(item.instance);
          return <div key={instanceId} style={{ padding: "8px 0", borderTop: "1px solid var(--border)", fontSize: 11.5 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <span>{extensionId} · {item.manifest.bundle?.version ?? "legacy"} · {item.instance.instance_key ?? "default"} · {item.instance.publisher_trusted === false ? "publisher trust blocked" : statusLabel}</span>
              <div style={{ display: "flex", gap: 5 }}>
              {item.instance.status !== "staging" && <button type="button" className="btn-ghost" style={{ fontSize: 11 }} disabled={!!changingExtension || !!removingExtension || item.instance.status === "disabled" && item.instance.publisher_trusted === false} onClick={() => void changeProjectExtensionLifecycle(instanceId, item.instance.status !== "active")}>
                {changingExtension === instanceId ? "Updating…" : item.instance.status === "active" ? "Pause" : item.instance.publisher_trusted === false ? "Resume blocked" : "Resume"}
              </button>}
              <button type="button" className="btn-ghost" style={{ fontSize: 11 }} disabled={!!removingExtension} onClick={() => void uninstallChannelExtension(instanceId)}>
                {removingExtension === instanceId ? "Uninstalling…" : "Uninstall"}
              </button>
              </div>
            </div>
            {storageApps.map(app => <MicroAppStorageStatus key={`${app.installationId}:${app.appId}`} spaceId={spaceId} projectId={projectId}
              installationId={app.installationId} appId={app.appId} name={app.name} session={session} />)}
            {projectId && hasReviewableProjectExtensionResources(item.manifest.resourceRequirements) && <ExtensionResourceGrantReview
              spaceId={spaceId} projectId={projectId} instanceId={instanceId}
              requirements={(item.manifest.resourceRequirements ?? []).filter(requirement => requirement.kind === "structured_data" || requirement.kind === "objects" || requirement.kind === "jobs" || requirement.kind === "knowledge")} session={session} />}
            {item.instance.status === "staging" && <div style={{ color: "var(--text3)", fontSize: 11 }}>Setup did not finish. This extension is not available to workers or channels. If this was a reviewed Project update, resume its exact durable request here.
              <button type="button" className="btn-ghost" style={{ display: "block", marginTop: 5, fontSize: 11 }} disabled={!!recoveringProjectUpdate || !!removingExtension} onClick={() => void recoverProjectExtensionUpdate(instanceId)}>
                {recoveringProjectUpdate === instanceId ? "Revalidating and resuming…" : "Resume staged update"}
              </button>
            </div>}
            {releaseProvenance && <div style={{ marginTop: 4, color: "var(--text3)", fontSize: 10.5 }}>
              Verified release {releaseProvenance.version} · manifest <code>{releaseProvenance.manifestSha256}</code> · host-built artifact <code>{releaseProvenance.hostArtifactSha256}</code> · publisher key <code>{releaseProvenance.publisherKeyId}</code> · signature {item.instance.publisher_trusted === false ? "valid but publisher key revoked" : "valid"}
              {releaseProvenance.publisherPayloadSha256 && <> · signed source payload <code>{releaseProvenance.publisherPayloadSha256}</code></>}
              {!releaseProvenance.trusted && item.instance.publisher_trusted !== false && " · current publisher trust unavailable"}
            </div>}
            {item.instance.publisher_trusted === false && <div role="alert" style={{ color: "var(--text2)", fontSize: 11 }}>The publisher key for this installed release is no longer trusted{item.instance.publisher_revoked_at ? ` (revoked ${new Date(item.instance.publisher_revoked_at).toLocaleString()})` : "."} The host blocks new work and resume attempts. Review a release signed by a currently trusted key before reinstalling.</div>}
            {item.instance.status !== "staging" && item.manifest.bundle?.version && <ExtensionReleaseControls spaceId={spaceId} projectId={projectId} session={session} installation={{ instance_id: instanceId, extension_id: extensionId,
              version: item.manifest.bundle.version, release_version: item.instance.release_version ?? null,
              ...(item.instance.generation !== undefined ? { generation: item.instance.generation } : {}),
              ...(item.instance.manifest_sha256 !== undefined ? { manifest_sha256: item.instance.manifest_sha256 } : {}),
              permissions: item.manifest.declaredPermissions ?? [], capabilities: item.manifest.capabilityRequirements ?? [] }} />}
          </div>;
        })}
      </details>}
      {projectId && canManage && settingsOnlyInstallations.length > 0 && <details style={{ marginBottom: 12, padding: 12, border: "1px solid var(--border)", borderRadius: 8 }}>
        <summary style={{ cursor: "pointer", fontSize: 12, fontWeight: 600 }}>Configuration for non-Canvas extensions ({settingsOnlyInstallations.length})</summary>
        <p style={{ fontSize: 11.5, color: "var(--text3)" }}>These fields use the installed extension's declared schema. Values are checked and stored by the host for this installation; manage provider credentials in Connections.</p>
        {settingsOnlyInstallations.map(item => {
          const instanceId = item.instance.instance_id;
          const schema = item.manifest.settingsSchema;
          if (!instanceId || !schema) return null;
          const capabilities = new Set(item.manifest.capabilityRequirements ?? []);
          const permissions = new Set(item.manifest.declaredPermissions ?? []);
          return <div key={instanceId} style={{ borderTop: "1px solid var(--border)", paddingTop: 8, marginTop: 8 }}>
            <strong style={{ fontSize: 11.5 }}>{item.manifest.id ?? item.instance.extension_id} · {item.instance.instance_key ?? "default"}</strong>
            <ExtensionSettingsForm spaceId={spaceId} appId={item.manifest.id ?? item.instance.extension_id} schema={schema} session={session}
              canConfigure={capabilities.has("extension.settings.configure") && permissions.has("extension.settings.configure")}
              projectScope={{ projectId, installationId: instanceId }} loadAudit={() => callProjectExtensionSettingsAudit(spaceId, projectId, instanceId, session)} />
            {item.manifest.settingsActivation === "owner_publish" && capabilities.has("extension.settings.configure")
              && permissions.has("extension.settings.configure") && <ExtensionAgentMaintenanceDelegation
                spaceId={spaceId} projectId={projectId} installationId={instanceId} session={session} />}
          </div>;
        })}
      </details>}
      {CHANNELS.map((ch) => {
        const link = byId.get(ch.id);
        const connected = !!link;
        const on = !!link?.enabled;
        const boundInstallation = extensionInstallations.find((installation) => installation.instance_id === link?.extension_instance_id);
        const connectionRequirements = (boundInstallation && boundInstallation.status === "active" ? boundInstallation.connections ?? [] : []).filter((connection) => connection.required);
        const currentCustomerTestResult = customerTestResult?.installation_id === boundInstallation?.instance_id ? customerTestResult : null;
        const showing = open === ch.id;
        return (
          <div key={ch.id} className="settings-row" style={{ display: "block" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <div>
                <div style={{ fontSize: 13, color: "var(--text)" }}>{ch.name}</div>
                <div style={{ fontSize: 11.5, color: "var(--text3)", marginTop: 2 }}>
                  {connected ? (boundInstallation?.status === "disabled" ? "Connected; customer handler is paused" : on ? "Receiving messages" : "Connected but turned off") : ch.pitch}
                </div>
              </div>
              {canManage ? (
                <div style={{ display: "flex", gap: 8 }}>
                  {connected && (
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={busy}
                      onClick={() => void act(ch.id, on ? "disconnect" : "enable")}
                    >
                      {on ? "Turn off" : "Turn on"}
                    </button>
                  )}
                  {ch.pairable ? (
                    <button
                      type="button"
                      className="btn-ghost"
                      disabled={busy}
                      onClick={() => {
                        if (showing) {
                          setOpen(null);
                          setPairing(null);
                          setAdvanced(null);
                        } else {
                          void startPair(ch.id);
                        }
                      }}
                    >
                      {showing ? "Close" : connected ? "Add another" : "Connect"}
                    </button>
                  ) : (
                    <span style={{ fontSize: 12, color: "var(--text3)" }}>Automatic</span>
                  )}
                </div>
              ) : (
                <span style={{ fontSize: 12, color: "var(--text3)" }}>{on ? "On" : connected ? "Off" : "—"}</span>
              )}
            </div>
            {ch.id === "whatsapp" && <WhatsAppMemberAccessPanel spaceId={spaceId} projectId={projectId ?? null}
              extensionInstanceId={boundInstallation?.instance_id ?? null} session={session}
              canManage={canManage} connected={connected} enabled={on}
              routingMode={link?.member_routing_mode ?? "staff_and_customers"} onChanged={onChanged} />}
            {ch.id === "discord" && (() => {
              const attachments = mediaCapabilities?.channels.discord?.inbound_attachments;
              if (!attachments) return <p role="status" style={{ margin: "6px 0 0", fontSize: 11, color: "var(--text3)" }}>
                {mediaCapabilitiesError ? "Discord attachment support details are unavailable." : "Loading Discord attachment limits…"}
              </p>;
              const mib = (bytes: number) => `${bytes / (1024 * 1024)} MiB`;
              return <p aria-label="Discord attachment support" style={{ margin: "6px 0 0", fontSize: 11, color: "var(--text3)", lineHeight: 1.5 }}>
                {attachments.supported
                  ? `Attachments: ephemeral uploads only · Naelao limit ${attachments.max_files} files, ${mib(attachments.max_file_bytes)} each and ${mib(attachments.max_total_bytes)} total · private storage for up to ${attachments.retained_up_to_days} days.`
                  : "Inbound attachments are not supported."}
                {!attachments.ordinary_server_attachments_supported && " Ordinary server attachments are unavailable."}
                {attachments.extension_file_handles && " An installed channel handler can receive exact-message attachment access only after an owner approves its declared text or image mode; image access is limited to one PNG, JPEG or WebP up to 480 KiB."}
                {` ${attachments.content_type_behavior}`}
              </p>;
            })()}
            {connected && canManage && <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 9 }}>
              <label htmlFor={`channel-model-${ch.id}`} style={{ fontSize: 11.5, color: "var(--text3)" }}>Reply model</label>
              <select id={`channel-model-${ch.id}`} aria-label={`${ch.name} reply model`} disabled={busy} value={link?.model_override ?? ""} onChange={(event) => void setChannelModel(ch.id, event.target.value)} style={{ maxWidth: 360, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 7, padding: "6px 8px", fontSize: 12 }}>
                <option value="">Use Space default</option>
                {ALLOWED_MODELS.map((model) => <option key={model} value={model}>{modelLabel(model)}</option>)}
              </select>
            </div>}

            {connected && canManage && projectId && <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 9 }}>
              <label htmlFor={`channel-extension-${ch.id}`} style={{ fontSize: 11.5, color: "var(--text3)" }}>Customer handler</label>
              <select id={`channel-extension-${ch.id}`} aria-label={`${ch.name} customer channel handler`} disabled={busy} value={link?.extension_instance_id ?? ""} onChange={(event) => void bindExtension(ch.id, event.target.value)} style={{ maxWidth: 360, background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 7, padding: "6px 8px", fontSize: 12 }}>
                <option value="">No customer extension bound (hold for human review)</option>
                {extensionsLoading && <option disabled value="__loading">Loading handlers…</option>}
                {boundInstallation?.status === "disabled" && <option disabled value={boundInstallation.instance_id}>{boundInstallation.extension_id} · paused (resume before binding)</option>}
                {extensionInstallations.filter((installation) => installation.status === "active" && installation.channels.some((declaration) => declaration.provider === ch.id)).map((installation) => (
                  <option key={installation.instance_id} value={installation.instance_id}>{installation.extension_id} · {installation.scope === "PROJECT_SHARED" ? "shared" : "project"}</option>
                ))}
              </select>
            </div>}

            {connected && canManage && projectId && connectionRequirements.length > 0 && (
              <div role="status" aria-label="Required provider connections" style={{ marginTop: 8, fontSize: 11.5, color: "var(--text2)" }}>
                <span style={{ color: "var(--text3)" }}>Extension setup requirements: </span>
                {connectionRequirements.map((connection, index) => {
                  const configured = !!byId.get(connection.provider)?.enabled;
                  return <React.Fragment key={connection.id}>
                    {index > 0 ? "; " : ""}{connection.purpose} ({connection.provider}: {configured ? "configured" : "not configured"})
                  </React.Fragment>;
                })}
              </div>
            )}

            {ch.id === "whatsapp" && connected && on && canManage && projectId && boundInstallation?.status === "active"
              && boundInstallation.channels.some(declaration => declaration.provider === "whatsapp") && (
              <div aria-label="Test WhatsApp customer handler" style={{ marginTop: 10, padding: 9, border: "1px solid var(--border)", borderRadius: 7 }}>
                <strong style={{ fontSize: 11.5 }}>Test as customer · one synthetic message</strong>
                <p style={{ margin: "4px 0 7px", color: "var(--text3)", fontSize: 10.5, lineHeight: 1.5 }}>
                  Runs the active signed WhatsApp handler in an isolated turn. No provider message is sent, Knowledge or model answer is run, attachment is read, or session state saved. Answer requests and session changes are shown as proposals.
                </p>
                <label htmlFor="whatsapp-customer-test-message" style={{ display: "block", fontSize: 11, color: "var(--text2)" }}>Synthetic customer message</label>
                <textarea id="whatsapp-customer-test-message" value={customerTestMessage} maxLength={2_000}
                  onChange={event => { setCustomerTestMessage(event.target.value); setCustomerTestResult(null); setCustomerTestError(null); }}
                  placeholder="For example, I need help with my order" disabled={customerTestBusy}
                  style={{ display: "block", boxSizing: "border-box", width: "100%", minHeight: 64, margin: "4px 0 7px", background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 7, padding: 8, font: "inherit", fontSize: 12 }} />
                <button type="button" className="btn-ghost" disabled={customerTestBusy || busy || !customerTestMessage.trim()}
                  onClick={() => void runCustomerExtensionSimulation(boundInstallation.instance_id)}>
                  {customerTestBusy ? "Running isolated handler…" : "Run customer simulation"}
                </button>
                {customerTestError && <p role="alert" style={{ color: "var(--danger, #d33)", fontSize: 11 }}>{customerTestError}</p>}
                {currentCustomerTestResult && <div role="status" aria-label="WhatsApp customer simulation result" style={{ marginTop: 8, fontSize: 11 }}>
                  {currentCustomerTestResult.handoff && <div style={{ marginBottom: 8 }}><strong>Would route to staff review</strong><div style={{ color: "var(--text3)" }}>No inbox item or notification was created by this simulation.</div></div>}
                  {currentCustomerTestResult.reply && <>
                    <strong>Handler reply · not sent</strong>
                    <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: "4px 0 8px", padding: 7, background: "var(--surface2)", borderRadius: 6 }}>{currentCustomerTestResult.reply.text}</pre>
                  </>}
                  {currentCustomerTestResult.answer_request && <div style={{ marginBottom: 8 }}>
                    <strong>Generated answer requested · not run</strong>
                    <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: "4px 0", padding: 7, background: "var(--surface2)", borderRadius: 6 }}>{currentCustomerTestResult.answer_request.question}</pre>
                    {currentCustomerTestResult.answer_request.attachment_count > 0 && <span>{currentCustomerTestResult.answer_request.attachment_count} attachment(s) were requested but not read.</span>}
                  </div>}
                  {!!currentCustomerTestResult.staged_session_updates && <details style={{ marginBottom: 8 }}>
                    <summary>Session changes · not saved</summary>
                    <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 180, overflow: "auto" }}>{JSON.stringify(currentCustomerTestResult.staged_session_updates, null, 2)}</pre>
                  </details>}
                  <div style={{ color: "var(--text3)" }}>{currentCustomerTestResult.disclosure}</div>
                </div>}
              </div>
            )}

            {showing && canManage && (
              <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--border)" }}>
                {busy && !pairing && (
                  <p style={{ fontSize: 12, color: "var(--text3)" }}>Getting your link ready…</p>
                )}

                {pairing && pairing.mode === "scan" && (
                  <div style={{ display: "flex", gap: 20, flexWrap: "wrap", alignItems: "flex-start" }}>
                    <QrCode value={pairing.pair_url} size={168} label={`Connect ${ch.name}`} />
                    <div style={{ flex: 1, minWidth: 200 }}>
                      <ol style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: "var(--text2)", lineHeight: 1.7 }}>
                        {pairing.steps.map((s, i) => (
                          <li key={i}>{s}</li>
                        ))}
                      </ol>
                      <a
                        href={pairing.pair_url}
                        target="_blank"
                        rel="noreferrer"
                        style={{ display: "inline-block", marginTop: 10, fontSize: 12, color: "var(--accent)" }}
                      >
                        Open on this device instead →
                      </a>
                      <p style={{ fontSize: 11, color: "var(--text3)", marginTop: 8 }}>
                        This code works once, and expires in{" "}
                        {Math.round(pairing.expires_in_seconds / 60)} minutes.
                      </p>
                    </div>
                  </div>
                )}

                {pairing && pairing.mode === "redirect" && (
                  <p style={{ fontSize: 12, color: "var(--text2)" }}>
                    Taking you to {ch.name} to choose where the assistant should live…
                  </p>
                )}

                {/* Keep custom provider app setup available for workspaces where the Naelao app
                    cannot be installed. */}
                <div style={{ marginTop: 14 }}>
                  {advanced !== ch.id ? (
                    <button
                      type="button"
                      className="btn-ghost"
                      style={{ fontSize: 11.5, padding: 0 }}
                      onClick={() => setAdvanced(ch.id)}
                    >
                      Set up your own {ch.name} app instead
                    </button>
                  ) : (
                    <div style={{ paddingTop: 10, borderTop: "1px solid var(--border)" }}>
                      <label style={{ fontSize: 11.5, color: "var(--text2)", display: "block", marginBottom: 4 }}>
                        {ch.secretLabel}
                      </label>
                      <input
                        type="password"
                        className="search-bar"
                        style={{ width: "100%" }}
                        value={secret}
                        placeholder={`Paste your ${ch.secretLabel.toLowerCase()}`}
                        onChange={(e) => setSecret(e.target.value)}
                        autoComplete="off"
                      />
                      <p style={{ fontSize: 11, color: "var(--text3)", margin: "6px 0 10px", lineHeight: 1.5 }}>
                        Find it in {ch.where}. It is encrypted and stored in the credential vault — the assistant
                        never sees it.
                      </p>
                      {ch.id === "whatsapp" && (
                        <>
                          <div style={{ padding: "10px 0", marginBottom: 8, borderTop: "1px solid var(--border)", borderBottom: "1px solid var(--border)" }}>
                            <strong style={{ fontSize: 12 }}>Optional: send directly through Meta</strong>
                            <p style={{ fontSize: 11, color: "var(--text3)", margin: "5px 0 8px", lineHeight: 1.5 }}>
                              The simple paired setup uses Naelao’s configured Twilio sender when available. To send from your own WhatsApp Business number without Twilio, add the Meta phone-number ID and a token with WhatsApp messaging access. Meta may charge message fees; this is an advanced setup.
                            </p>
                            <label style={{ fontSize: 11.5, color: "var(--text2)", display: "block", marginBottom: 4 }}>Meta WhatsApp Business phone-number ID</label>
                            <input className="search-bar" style={{ width: "100%" }} value={whatsappPhoneNumberId} placeholder="Numeric phone-number ID" onChange={(e) => setWhatsappPhoneNumberId(e.target.value)} autoComplete="off" />
                            <label style={{ fontSize: 11.5, color: "var(--text2)", display: "block", margin: "8px 0 4px" }}>Meta WhatsApp Cloud API access token</label>
                            <input type="password" className="search-bar" style={{ width: "100%" }} value={whatsappAccessToken} placeholder="System-user or other supported access token" onChange={(e) => setWhatsappAccessToken(e.target.value)} autoComplete="new-password" />
                          </div>
                          <label style={{ fontSize: 11.5, color: "var(--text2)", display: "block", marginBottom: 4 }}>
                            WhatsApp Cloud API Access Token (for voice notes)
                          </label>
                          <input
                            type="password"
                            className="search-bar"
                            style={{ width: "100%" }}
                            value={mediaAccessToken}
                            placeholder="Optional bearer token from Meta"
                            onChange={(e) => setMediaAccessToken(e.target.value)}
                            autoComplete="off"
                          />
                          <p style={{ fontSize: 11, color: "var(--text3)", margin: "6px 0 10px", lineHeight: 1.5 }}>
                            Needed only to download voice-note media. It is stored encrypted and never sent to the agent.
                          </p>
                        </>
                      )}
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={busy || secret.trim().length === 0}
                        onClick={() => void act(ch.id, "connect")}
                      >
                        {busy ? "Connecting…" : "Connect"}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {webhookUrl?.channel === ch.id && (
              <div style={{ marginTop: 10, padding: 10, background: "var(--bg2)", borderRadius: 8 }}>
                <div style={{ fontSize: 11.5, color: "var(--text2)", marginBottom: 6 }}>
                  One more step — paste this webhook URL into {ch.name}, or nothing will arrive:
                </div>
                <code style={{ fontSize: 11, wordBreak: "break-all", color: "var(--text)" }}>{webhookUrl.url}</code>
              </div>
            )}
          </div>
        );
      })}
      {error && <p style={{ fontSize: 12, color: "var(--danger, #d33)", marginTop: 8 }}>{error}</p>}
      {!canManage && (
        <p style={{ fontSize: 11.5, color: "var(--text3)", marginTop: 10 }}>
          Only an owner or admin of this business can connect a channel.
        </p>
      )}
    </div>
  );
}
