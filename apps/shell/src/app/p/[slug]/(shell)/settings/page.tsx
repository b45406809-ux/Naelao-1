"use client";


// Settings — space identity, members, connected apps, AI controls, and personal preferences.
// that's always there regardless of role. Scoped to whichever space is currently active
// (useActiveSpace) — the selected Space's settings when one is selected, the product root's own
// (much smaller) settings otherwise.
//
// Billing and commerce are managed by platform subscriptions and user-installed extensions, not
// by a product-specific billing surface here.
//
// Role gating follows canManageSpaceSettings exactly (the same helper the Dashboard tab uses,
// itself written after a real bug where an exact "admin" string match locked out a Space owner
// owner) — a plain member always gets a real, honest read-only view rather than a hidden tab, since
// seeing what's configured without being able to change it is not the same bug class as not being
// told a control exists at all.

import * as React from "react";
import "@/app/live-admin.css";
import { botColor, initialOf } from "@/lib/bot-color";
import { LiveIcon, type LiveIconName } from "@/components/live/icons";
import Link from "next/link";
import { ALLOWED_MODELS, effortOptionsForModel } from "@naelao/billing-core";
import { MediaModelsPanel } from "@/components/MediaModelsPanel";
import { useProduct } from "@/lib/product-context";
import { useSessionCredentials } from "@/lib/auth-provider";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { useRouter } from "next/navigation";
import { canManageSpaceSettings } from "@/lib/roles";
import { PRESENTATION_PROFILE_LABELS, usePresentationProfile, type PresentationProfile, type TechnicalDetailFilter } from "@/lib/presentation-profile";
import { PlanLimitNotice } from "@/components/PlanLimitNotice";
import { previewEffort } from "@/lib/plan-api";
import { SpaceComputerPanel } from "@/components/SpaceComputerPanel";
import { readPlanLimitInfo, type PlanLimitInfo } from "@/lib/plan-format";
import { AssistantChannelsPanel } from "@/components/AssistantChannelsPanel";
import { AssistantVoicePanel } from "@/components/AssistantVoicePanel";
import { SpaceCoordinationPanel } from "@/components/SpaceCoordinationPanel";
import { DomainGlossaryPanel } from "@/components/DomainGlossaryPanel";
import { ArchiveKeyRotationPanel } from "@/components/ArchiveKeyRotationPanel";
import { AttachmentOcrSettings } from "@/components/AttachmentOcrSettings";
import { VideoFrameAnalysisSettings } from "@/components/VideoFrameAnalysisSettings";
import { SpaceMemberOnboardingPanel } from "@/components/SpaceMemberOnboardingPanel";
import {
  getMe,
  exportMyProductData,
  updateMe,
  deleteMe,
  listMySpaces,
  getShellManifest,
  listSpaceMembers,
  getAssistantPolicy,
  updateAssistantPolicy,
  updateModelConfig,
  ApiError,
  getByokStatus,
  setByokKey,
  selectByokKey,
  deleteByokKey,
  getConnectorStatus,
  getProductUserBillingStatus,
  listMyProductInbox,
  markMyProductInboxNotificationRead,
  previewMyProductMicroAppArchives,
  restoreMyProductMicroAppArchives,
  type ProductUserMe,
  type ProductUserBillingStatus,
  type ProductUserInboxNotification,
  type ProductUserMicroAppArchiveSnapshot,
  type ProductUserMicroAppArchivePreview,
  type SpaceSummary,
  type ShellManifest,
  type SpaceMember,
  type AssistantPolicy,
  type ConnectorInfo,
  type ByokProviderStatus,
  getCustomModelLifecycle,
  listCustomModelTestSets,
  saveCustomModelTestSet,
  deleteCustomModelTestSet,
  updateCustomModelLifecycle,
  type CustomModelLifecycle,
  type SessionCredentials,
} from "@/lib/api";

const MODEL_LABELS: Record<string, string> = {
  "openrouter/z-ai/glm-5.3-flash": "GLM 5.3 Flash — default, cheapest",
  "openrouter/deepseek/deepseek-v4.1-flash-1017": "DeepSeek V4.1 Flash — economy",
  "openrouter/anthropic/claude-haiku-5.5": "Claude Haiku 5.5 — fast",
  "openrouter/anthropic/claude-sonnet-5.5": "Claude Sonnet 5.5 — balanced",
  "openrouter/anthropic/claude-opus-5.5": "Claude Opus 5.5 — most capable",
};

type SectionId = "general" | "safety" | "privacy" | "people" | "billing" | "developer";


export default function SettingsPage() {
  const product = useProduct();
  const router = useRouter();
  const creds = useSessionCredentials();
  const { session, signOut } = useProductAuth();
  const { activeSpaceId, activeSpaceName, isChildSpace } = useActiveSpace();

  const [tab, setTab] = React.useState<SectionId>("general");
  const [me, setMe] = React.useState<ProductUserMe | null>(null);
  const [customerBilling, setCustomerBilling] = React.useState<ProductUserBillingStatus | null>(null);
  const [customerBillingError, setCustomerBillingError] = React.useState(false);
  const [space, setSpace] = React.useState<SpaceSummary | null>(null);
  const [manifest, setManifest] = React.useState<ShellManifest | null>(null);
  const [members, setMembers] = React.useState<SpaceMember[]>([]);
  const [policy, setPolicy] = React.useState<AssistantPolicy | null>(null);
  const [connectors, setConnectors] = React.useState<ConnectorInfo[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState(false);

  const load = React.useCallback(() => {
    if (!creds) return;
    setLoading(true);
    setLoadError(false);
    setCustomerBillingError(false);
    const settle = <T,>(p: Promise<T>, set: (v: T) => void) => p.then(set).catch(() => {});
    Promise.allSettled([
      settle(getMe(product.space_id, creds), setMe),
      getProductUserBillingStatus(product.space_id, creds).then(setCustomerBilling).catch(() => setCustomerBillingError(true)),
      settle(getShellManifest(activeSpaceId, creds), setManifest),
      settle(getAssistantPolicy(activeSpaceId, creds), setPolicy),
      isChildSpace
        ? settle(
            listMySpaces(product.space_id, creds).then((list) => list.find((b) => b.id === activeSpaceId) ?? null),
            setSpace
          )
        : Promise.resolve(),
      isChildSpace ? settle(listSpaceMembers(activeSpaceId, creds), setMembers) : Promise.resolve(),
      isChildSpace ? settle(getConnectorStatus(activeSpaceId, creds), setConnectors) : Promise.resolve(),
    ]).finally(() => setLoading(false));
  }, [creds, product.space_id, activeSpaceId, isChildSpace]);

  React.useEffect(() => { load(); }, [load]);

  const canManage = canManageSpaceSettings(isChildSpace, space?.role);

  const sections: Array<{ id: SectionId; label: string; icon: LiveIconName }> = [
    { id: "general", label: "General", icon: "gear" },
    { id: "safety", label: "Safety and approvals", icon: "check" },
    { id: "privacy", label: "Privacy and data", icon: "book" },
    // "Members" (not the board's "People and roles") keeps the invitation spec's exact-text tab.
    { id: "people", label: "Members", icon: "spaces" },
    { id: "billing", label: "Billing", icon: "card" },
    { id: "developer", label: "Developer and API", icon: "plug" },
  ];
  const current = sections.find((item) => item.id === tab) ?? sections[0]!;

  const modelHint = <p className="technical-filter-hint lpa-set-sub" data-filter-hint="model_routing">Model and provider controls are hidden by your presentation profile. Switch to Advanced under Workspace presentation to show them.</p>;

  return (
    <div className="lpa-page lp-settings-page">
      <div className="lpa-wrap">
        <header className="lpa-head">
          <h1>Settings</h1>
          <span className="lpa-head-sub">{activeSpaceName ?? product.product_name}</span>
        </header>
        <div className="lpa-grid lpa-grid-side">
          <nav className="lpa-nav" aria-label="Settings sections">
            {sections.map((item) => (
              <button
                type="button"
                key={item.id}
                className="lpa-nav-item"
                aria-current={tab === item.id ? "page" : undefined}
                onClick={() => setTab(item.id)}
              >
                <LiveIcon name={item.icon} size={16} />
                {item.label}
              </button>
            ))}
          </nav>

          <section className="lpa-card lpa-set-card" aria-label={current.label}>
            {tab === "general" && <>
              <GeneralTab
                isChildSpace={isChildSpace}
                space={space}
                activeSpaceName={activeSpaceName}
                productName={product.product_name}
              />
              {modelHint}
              <div data-technical-detail="model_routing">
                <AiTab part="model" spaceId={activeSpaceId} creds={creds} policy={policy} canManage={canManage} isChildSpace={isChildSpace} mediaModels={manifest} onChanged={(p) => setPolicy(p)} />
              </div>
              <PersonalTab
                part="account"
                me={me}
                customerBilling={customerBilling}
                customerBillingError={customerBillingError}
                session={session}
                productSlug={product.slug}
                productSpaceId={product.space_id}
                restoreSpaceId={activeSpaceId}
                signOut={signOut}
                router={router}
              />
              <PresentationSettings />
              <details className="lpa-more">
                <summary>Advanced</summary>
                <div className="lpa-more-body">
                  <div className="lpa-set-group">
                    <div className="lpa-set-row">
                      <div><div className="lpa-set-label">Space ID</div></div>
                      <code className="lpa-code">{activeSpaceId}</code>
                    </div>
                    {manifest?.space_type_id && (
                      <div className="lpa-set-row">
                        <div><div className="lpa-set-label">Space type</div></div>
                        <code className="lpa-code">{manifest.space_type_id}</code>
                      </div>
                    )}
                  </div>
                  {creds && <AssistantChannelsPanel spaceId={activeSpaceId} session={creds} canManage={canManage} />}
                  {creds && <AssistantVoicePanel spaceId={activeSpaceId} session={creds} canManage={canManage} />}
                  {isChildSpace && creds && <SpaceComputerPanel spaceId={activeSpaceId} session={creds} canManage={canManage} />}
                  {isChildSpace && creds && <SpaceCoordinationPanel spaceId={activeSpaceId} session={creds} canManage={canManage} />}
                </div>
              </details>
            </>}

            {tab === "safety" && <>
              <div className="lpa-set-title">Safety and approvals</div>
              <div className="lpa-set-intro">How much your bots may do before they ask you.</div>
              <AiTab part="safety" spaceId={activeSpaceId} creds={creds} policy={policy} canManage={canManage} isChildSpace={isChildSpace} mediaModels={manifest} onChanged={(p) => setPolicy(p)} />
              <div className="lpa-set-group">
                <div className="lpa-set-row">
                  <div>
                    <div className="lpa-set-label">Waiting approvals</div>
                    <div className="lpa-set-sub">Payments, emails and publishing your bots asked you about.</div>
                  </div>
                  <Link className="lpa-btn lpa-btn-sm" href={`/p/${product.slug}/approvals`}>Open approvals</Link>
                </div>
                <div className="lpa-set-row">
                  <div>
                    <div className="lpa-set-label">Per-bot spend caps</div>
                    <div className="lpa-set-sub">Each bot's daily cap is in its settings under Budget and limits.</div>
                  </div>
                  <Link className="lpa-btn lpa-btn-sm" href={`/p/${product.slug}/bots`}>Bots</Link>
                </div>
              </div>
            </>}

            {tab === "privacy" && <>
              <div className="lpa-set-title">Privacy and data</div>
              <div className="lpa-set-intro">Your copy of your data, and what happens to it.</div>
              <PersonalTab
                part="privacy"
                me={me}
                customerBilling={customerBilling}
                customerBillingError={customerBillingError}
                session={session}
                productSlug={product.slug}
                productSpaceId={product.space_id}
                restoreSpaceId={activeSpaceId}
                signOut={signOut}
                router={router}
              />
              <details className="lpa-more">
                <summary>Advanced</summary>
                <div className="lpa-more-body">
                  <ArchiveKeyRotationPanel spaceId={activeSpaceId} session={creds} canManage={canManage} />
                  {isChildSpace && <AttachmentOcrSettings spaceId={activeSpaceId} session={creds} canManage={canManage} />}
                  {isChildSpace && <VideoFrameAnalysisSettings spaceId={activeSpaceId} session={creds} canManage={canManage} />}
                  {creds && <DomainGlossaryPanel spaceId={activeSpaceId} creds={creds} canEdit={canManage} />}
                </div>
              </details>
            </>}

            {tab === "people" && (isChildSpace ? (
              <MembersTab
                members={members}
                spaceId={activeSpaceId}
                productSlug={product.slug}
                session={creds}
                canManage={canManage}
                canInviteAdmin={space?.role === "owner"}
              />
            ) : <>
              <div className="lpa-set-title">Members</div>
              <div className="lpa-set-intro">People are managed inside each Space. Open a Space from Spaces to see and invite its members.</div>
              <Link className="lpa-btn lpa-btn-sm" href={`/p/${product.slug}/discover?tab=spaces`}>Spaces</Link>
            </>)}

            {tab === "billing" && <>
              <div className="lpa-set-title">Billing</div>
              <div className="lpa-set-intro">The Space plan and your own subscription.</div>
              <div className="lpa-set-group">
                <div className="lpa-set-row">
                  <div>
                    <div className="lpa-set-label">Space plan</div>
                    <div className="lpa-set-sub">Capacity, models and monthly credits for this Space.</div>
                  </div>
                  <Link className="lpa-btn lpa-btn-sm" href={`/p/${product.slug}/plan`}>Plan</Link>
                </div>
                <div className="lpa-set-row">
                  <div>
                    <div className="lpa-set-label">Usage</div>
                    <div className="lpa-set-sub">Credits used, by day and by payer.</div>
                  </div>
                  <Link className="lpa-btn lpa-btn-sm" href={`/p/${product.slug}/usage`}>Usage</Link>
                </div>
              </div>
              <PersonalTab
                part="billing"
                me={me}
                customerBilling={customerBilling}
                customerBillingError={customerBillingError}
                session={session}
                productSlug={product.slug}
                productSpaceId={product.space_id}
                restoreSpaceId={activeSpaceId}
                signOut={signOut}
                router={router}
              />
            </>}

            {tab === "developer" && <>
              <div className="lpa-set-title">Developer and API</div>
              <div className="lpa-set-intro">Connected apps, models for speech and search, provider keys and private adapters.</div>
              {isChildSpace && <AppsTab spaceId={activeSpaceId} connectors={connectors} slug={product.slug} />}
              {modelHint}
              <div data-technical-detail="model_routing">
                <AiTab part="developer" spaceId={activeSpaceId} creds={creds} policy={policy} canManage={canManage} isChildSpace={isChildSpace} mediaModels={manifest} onChanged={(p) => setPolicy(p)} />
              </div>
            </>}

            {loading && <p className="lpa-status" role="status">Loading…</p>}
            {loadError && <div className="lpa-alert" role="alert">Some settings couldn't be loaded. <button type="button" className="lpa-btn lpa-btn-sm" onClick={load}>Retry</button></div>}

            <div className="lpa-set-foot">
              <button type="button" className="lpa-btn" onClick={() => setTab("privacy")}>Export all data</button>
              {isChildSpace ? <span className="lpa-set-sub">Space deletion is managed by the Space owner in the account controls.</span> : null}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

// ── General ─────────────────────────────────────────────────────────────────

function GeneralTab({
  isChildSpace,
  space,
  activeSpaceName,
  productName,
}: {
  isChildSpace: boolean;
  space: SpaceSummary | null;
  activeSpaceName: string | null;
  productName: string;
}) {
  return (
    <div>
      <div className="lpa-set-title">General</div>
      <div className="lpa-set-intro">
        {isChildSpace ? "Basic information about this Space." : "Basic information about this workspace."}
      </div>
      <div className="lpa-set-group">
        <div className="lpa-set-row">
          <div>
            <div className="lpa-set-label">{isChildSpace ? "Space name" : "Workspace name"}</div>
            <div className="lpa-set-sub">Shown to guests and in invites. Renaming happens from the builder dashboard.</div>
          </div>
          <span className="lpa-select" style={{ display: "inline-flex", alignItems: "center", backgroundImage: "none" }}>{activeSpaceName ?? productName}</span>
        </div>
        {isChildSpace && space && (
          <div className="lpa-set-row">
            <div>
              <div className="lpa-set-label">Your role</div>
              <div className="lpa-set-sub">Member since {new Date(space.joined_at).toLocaleDateString()}{space.template_id ? ` · template ${space.template_id}` : ""}</div>
            </div>
            <span style={{ display: "flex", gap: 6 }}>
              <Badge color={space.role === "owner" ? "purple" : space.role === "admin" ? "blue" : "amber"}>{space.role}</Badge>
              <Badge color={space.space_status === "active" ? "green" : "amber"}>{space.space_status}</Badge>
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

function PresentationSettings() {
  const prefs = usePresentationProfile();
  const [saving, setSaving] = React.useState(false);
  const [message, setMessage] = React.useState<string | null>(null);
  async function changeProfile(value: PresentationProfile) {
    setSaving(true); setMessage(null);
    try { await prefs.saveProfile(value); setMessage("Your display preference was saved for this Space."); }
    catch { setMessage("Couldn't save this preference. Try again."); }
    finally { setSaving(false); }
  }
  async function toggleFilter(filter: TechnicalDetailFilter, checked: boolean) {
    const next = checked ? [...prefs.filters, filter] : prefs.filters.filter((item) => item !== filter);
    setSaving(true); setMessage(null);
    try { await prefs.saveFilters(next); }
    catch { setMessage("Couldn't save these detail filters. Try again."); }
    finally { setSaving(false); }
  }
  async function reset() {
    setSaving(true); setMessage(null);
    try { await prefs.resetToTemplateDefault(); setMessage("Restored this template's recommended display."); }
    catch { setMessage("Couldn't restore the template default. Try again."); }
    finally { setSaving(false); }
  }
  return <section aria-labelledby="presentation-heading" className="lpa-set-group">
    <div className="lpa-set-row" style={{ alignItems: "flex-start", flexWrap: "wrap", gap: 12 }}>
      <div style={{ flex: "1 1 280px" }}>
        <div id="presentation-heading" className="lpa-set-label">Workspace presentation</div>
        <div className="lpa-set-sub">Controls how much configuration and diagnostic detail you see. It does not change assistant access or permissions.</div>
      </div>
      <label style={{ display: "grid", gap: 4, minWidth: 190 }}>
        <span className="lpa-set-sub">Display profile</span>
        <select aria-label="Workspace presentation profile" className="lpa-select" value={prefs.profile} disabled={saving || prefs.loading} onChange={(event) => void changeProfile(event.target.value as PresentationProfile)}>
          {(Object.keys(PRESENTATION_PROFILE_LABELS) as PresentationProfile[]).map((profile) => <option key={profile} value={profile}>{PRESENTATION_PROFILE_LABELS[profile].title}</option>)}
        </select>
      </label>
    </div>
    <div style={{ padding: "0 0 14px" }}>
      <p className="lpa-set-sub" style={{ margin: "0 0 10px" }}>{PRESENTATION_PROFILE_LABELS[prefs.profile].detail}</p>
      <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
        {(Object.keys(prefs.labels) as TechnicalDetailFilter[]).map((filter) => <label key={filter} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, color: "var(--text2)" }}>
          <input type="checkbox" checked={prefs.filters.includes(filter)} disabled={saving || prefs.loading} onChange={(event) => void toggleFilter(filter, event.target.checked)} />
          Hide {prefs.labels[filter]}
        </label>)}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 12 }}>
        <button type="button" className="lpa-btn lpa-btn-sm" disabled={saving || prefs.loading || prefs.profile === prefs.templateDefault} onClick={() => void reset()}>Use template default ({PRESENTATION_PROFILE_LABELS[prefs.templateDefault].title})</button>
        {message && <span role="status" className="lpa-set-sub">{message}</span>}
        {prefs.error && <span role="alert" className="lpa-set-sub">{prefs.error}</span>}
      </div>
    </div>
  </section>;
}

// ── Members ─────────────────────────────────────────────────────────────────

function MembersTab({ members, spaceId, productSlug, session, canManage, canInviteAdmin }: {
  members: SpaceMember[];
  spaceId: string;
  productSlug: string;
  session: SessionCredentials | null;
  canManage: boolean;
  canInviteAdmin: boolean;
}) {
  return (
    <div>
      <div className="lpa-set-title">Members</div>
      <div className="lpa-set-intro">People who have access to this Space, and invitations.</div>

      <div className="lpa-set-group" aria-label="Space members">
        {members.length === 0 ? (
          <div className="lpa-empty">No members yet.</div>
        ) : (
          members.map((m) => {
            const name = m.display_name?.trim() || `${m.end_user_id.slice(0, 8)}…`;
            return (
              <div key={m.end_user_id} className="lpa-person-row">
                <span className="lpa-av" aria-hidden="true" style={{ width: 32, height: 32, fontSize: 13, background: botColor(m.end_user_id).hex }}>{initialOf(name)}</span>
                <span className="lpa-rowtext">
                  <strong>{name}</strong>
                  <span>Joined {new Date(m.joined_at).toLocaleDateString()}{m.status && m.status !== "active" ? ` · ${m.status}` : ""}</span>
                </span>
                <Badge color={m.role === "owner" ? "purple" : m.role === "admin" ? "blue" : "amber"}>{m.role}</Badge>
                <span className="lpa-set-sub">{m.role === "owner" || m.role === "admin" ? "Can pause bots and manage the Space" : "Uses their own bots"}</span>
              </div>
            );
          })
        )}
      </div>
      <p className="lpa-note" style={{ margin: "10px 0 16px" }}>Admins can pause any bot or remove it from a group. They can never read someone's private chats with their own bots.</p>

      <SpaceMemberOnboardingPanel spaceId={spaceId} session={session} canManage={canManage} canInviteAdmin={canInviteAdmin} members={members} />

    </div>
  );
}

// ── Connected apps ──────────────────────────────────────────────────────────

function AppsTab({ spaceId, connectors, slug }: { spaceId: string; connectors: ConnectorInfo[]; slug: string }) {
  const connected = connectors.filter((c) => c.connected);
  const available = connectors.filter((c) => !c.connected && c.status === "available");

  return (
    <div>
      <div className="lpa-set-group">
        <div className="lpa-set-row">
          <div>
            <div className="lpa-set-label">Connected apps</div>
            <div className="lpa-set-sub">
              {connected.length === 0 ? "Nothing connected yet." : connected.map((c) => c.name).join(", ")}
              {available.length > 0 ? ` · ${available.length} more app${available.length === 1 ? "" : "s"} available to connect` : ""}
            </div>
          </div>
          <Link href={`/p/${slug}/connectors`} className="lpa-btn lpa-btn-sm">Manage connections</Link>
        </div>
      </div>
    </div>
  );
}

// ── AI & Models ──────────────────────────────────────────────────────────────

function AiTab({
  part,
  spaceId,
  creds,
  policy,
  canManage,
  isChildSpace,
  onChanged,
  mediaModels,
}: {
  part: "model" | "safety" | "developer";
  mediaModels?: { stt_model?: string | null; tts_model?: string | null; vision_model?: string | null; embedding_model?: string | null } | null;
  spaceId: string;
  creds: { sessionToken: string; endUserId: string } | null;
  policy: AssistantPolicy | null;
  canManage: boolean;
  isChildSpace: boolean;
  onChanged: (p: AssistantPolicy) => void;
}) {
  const [model, setModel] = React.useState<string>("");
  const [effort, setEffort] = React.useState<string>("low");
  const [savingModel, setSavingModel] = React.useState(false);
  const [savingEffort, setSavingEffort] = React.useState(false);
  const [savingPolicy, setSavingPolicy] = React.useState(false);
  const [planNotice, setPlanNotice] = React.useState<(PlanLimitInfo & { blocked: boolean }) | null>(null);
  const product = useProduct();
  const planHref = `/p/${product.slug}/plan`;
  const [byok, setByok] = React.useState<ByokProviderStatus[]>([]);
  const [byokProvider] = React.useState("openrouter");
  const [byokLabel, setByokLabel] = React.useState("");
  const [byokKey, setByokKeyInput] = React.useState("");
  const [byokBusy, setByokBusy] = React.useState(false);
  const [byokError, setByokError] = React.useState<string | null>(null);
  const [byokNotice, setByokNotice] = React.useState<string | null>(null);
  const [adapterModelId, setAdapterModelId] = React.useState("");
  const [adapter, setAdapter] = React.useState<CustomModelLifecycle | null>(null);
  const [adapterBusy, setAdapterBusy] = React.useState(false);
  const [adapterMessage, setAdapterMessage] = React.useState<string | null>(null);
  const [adapterError, setAdapterError] = React.useState<string | null>(null);
  const [adapterProvenance, setAdapterProvenance] = React.useState("");
  const [adapterPurpose, setAdapterPurpose] = React.useState("");
  const [lawfulBasis, setLawfulBasis] = React.useState("consent");
  const [adapterBaseModel, setAdapterBaseModel] = React.useState("");
  const [adapterId, setAdapterId] = React.useState("");
  const [providerEvidence, setProviderEvidence] = React.useState("");
  const [testSetVersion, setTestSetVersion] = React.useState("");
  const [sampleCount, setSampleCount] = React.useState("20");
  const [evaluationScore, setEvaluationScore] = React.useState("0.8");
  const [evaluationThreshold, setEvaluationThreshold] = React.useState("0.8");
  const [testSetDraft, setTestSetDraft] = React.useState('{\n  "id": "support-v1",\n  "version": "v1",\n  "cases": [{ "input": "Example question", "expected": "Expected safe answer" }]\n}');
  const [savedTestSets, setSavedTestSets] = React.useState<Array<{ id: string; version: string; case_count: number }>>([]);

  const refreshByok = React.useCallback(async () => {
    if (!creds) return;
    try {
      setByok(await getByokStatus(spaceId, creds));
    } catch (err) {
      setByokError(err instanceof Error ? err.message : "Unable to load provider keys");
    }
  }, [creds, spaceId]);

  React.useEffect(() => { void refreshByok(); }, [refreshByok]);

  async function loadAdapter() {
    if (!creds || !/^custom\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(adapterModelId.trim())) return;
    setAdapterBusy(true); setAdapterError(null); setAdapterMessage(null);
    try {
      setAdapter(await getCustomModelLifecycle(spaceId, adapterModelId.trim(), creds));
      const result = await listCustomModelTestSets(spaceId, adapterModelId.trim(), creds).catch(() => ({ testSets: [] }));
      setSavedTestSets(result.testSets);
    }
    catch (err) { setAdapterError(err instanceof Error ? err.message : "Unable to load adapter lifecycle"); }
    finally { setAdapterBusy(false); }
  }
  async function adapterAction(action: string, extra: Record<string, unknown> = {}) {
    if (!creds || !adapterModelId.trim()) return;
    setAdapterBusy(true); setAdapterError(null); setAdapterMessage(null);
    try {
      await updateCustomModelLifecycle(spaceId, adapterModelId.trim(), creds, { action, ...extra });
      await loadAdapter();
      setAdapterMessage("Lifecycle record updated.");
    } catch (err) { setAdapterError(err instanceof Error ? err.message : "Unable to update adapter lifecycle"); }
    finally { setAdapterBusy(false); }
  }

  const providerLabel = (provider: string) => provider === "openrouter" ? "OpenRouter" : provider;

  async function addByokKey() {
    if (!creds || !byokKey.trim()) return;
    setByokBusy(true);
    setByokError(null);
    setByokNotice(null);
    try {
      await setByokKey(spaceId, creds, byokProvider, byokKey, byokLabel);
      setByokKeyInput("");
      setByokLabel("");
      await refreshByok();
      setByokNotice(`${providerLabel(byokProvider)} key added and selected for new runs.`);
    } catch (err) {
      setByokError(err instanceof Error ? err.message : "Unable to save provider key");
    } finally {
      setByokBusy(false);
    }
  }

  async function chooseByokKey(provider: string, keyId: string) {
    if (!creds) return;
    setByokBusy(true);
    setByokError(null);
    setByokNotice(null);
    try {
      await selectByokKey(spaceId, creds, provider, keyId);
      await refreshByok();
      setByokNotice(`${providerLabel(provider)} key selected.`);
    } catch (err) {
      setByokError(err instanceof Error ? err.message : "Unable to select provider key");
    } finally {
      setByokBusy(false);
    }
  }

  async function removeByokKey(provider: string, keyId: string) {
    if (!creds) return;
    setByokBusy(true);
    setByokError(null);
    setByokNotice(null);
    try {
      await deleteByokKey(spaceId, creds, provider, keyId);
      await refreshByok();
      setByokNotice("Provider key removed.");
    } catch (err) {
      setByokError(err instanceof Error ? err.message : "Unable to remove provider key");
    } finally {
      setByokBusy(false);
    }
  }

  async function toggleAutonomy(autonomous: boolean) {
    if (!creds) return;
    setSavingPolicy(true);
    try {
      const next = await updateAssistantPolicy(spaceId, creds, { approval_mode: autonomous ? "yolo" : "always_ask" });
      onChanged(next);
    } catch { /* the toggle just reverts visually since policy state didn't change */ } finally { setSavingPolicy(false); }
  }

  // Preview against the plan first (PATCH ?preview=1); only a clean preview is saved. A save may
  // still come back with plan_warnings (shadow mode) or a 402 plan_limit_exceeded.
  async function saveModelConfig(withEffort: boolean, setBusy: (busy: boolean) => void) {
    if (!creds || !model) return;
    setBusy(true); setPlanNotice(null);
    try {
      const preview = withEffort && effort ? await previewEffort(spaceId, creds, effort).catch(() => null) : null;
      if (preview && !preview.ok && preview.violations.length) {
        setPlanNotice({ violations: preview.violations, upgradeTo: preview.upgradeTo, blocked: true });
        return;
      }
      const saved = await updateModelConfig(spaceId, creds, model, withEffort ? effort : undefined);
      const warn = readPlanLimitInfo(saved);
      if (warn) setPlanNotice({ ...warn, blocked: false });
    } catch (e) {
      const limit = e instanceof ApiError && e.status === 402 ? readPlanLimitInfo(e.body) : null;
      if (limit) setPlanNotice({ ...limit, blocked: true });
    } finally { setBusy(false); }
  }

  const saveModel = () => saveModelConfig(false, setSavingModel);
  const saveEffort = () => saveModelConfig(true, setSavingEffort);

  return (
    <div>
      {planNotice && <PlanLimitNotice {...planNotice} planHref={planHref} />}

      {part === "safety" && <div className="lpa-set-group">
        <div className="lpa-set-row">
          <div>
            <div className="lpa-set-label">Autonomy</div>
            <div className="lpa-set-sub">
              {policy?.approval_mode === "yolo"
                ? "Runs within granted tools and configured limits; separate approval gates still apply."
                : "Asks before actions unless they are explicitly approved."}
            </div>
          </div>
          {canManage ? (
            <Toggle label="Autonomy mode" on={policy?.approval_mode === "yolo"} onChange={toggleAutonomy} disabled={savingPolicy || !policy} />
          ) : (
            <Badge color={policy?.approval_mode === "yolo" ? "green" : "blue"}>{policy?.approval_mode ?? "…"}</Badge>
          )}
        </div>
      </div>}
      {part === "model" && <div className="lpa-set-group">
        <div className="lpa-set-row">
          <div>
            <div className="lpa-set-label">Default model</div>
            <div className="lpa-set-sub">Used for chat and agent runs unless a session overrides it.</div>
          </div>
          {canManage ? (
            <div style={{ display: "flex", gap: 8 }}>
              <FormSelect value={model} onChange={(e) => setModel(e.target.value)} style={{ maxWidth: 260 }}>
                <option value="">Choose a model…</option>
                {ALLOWED_MODELS.map((m) => (
                  <option key={m} value={m}>{MODEL_LABELS[m] ?? m}</option>
                ))}
              </FormSelect>
              <Button onClick={saveModel} disabled={savingModel || !model}>{savingModel ? "…" : "Save"}</Button>
            </div>
          ) : (
            <span style={{ fontSize: 12, color: "var(--text2)" }}>Set by an admin</span>
          )}
        </div>
        <div className="lpa-set-row">
          <div>
            <div className="lpa-set-label">Effort</div>
            <div className="lpa-set-sub">
              How far the model above is allowed to reach for help — {effortOptionsForModel(model).find((o) => o.level === effort)?.description ?? "pick a model first"}
            </div>
          </div>
          {canManage ? (
            <div style={{ display: "flex", gap: 8 }}>
              <FormSelect value={effort} onChange={(e) => setEffort(e.target.value)} style={{ maxWidth: 160 }} disabled={!model}>
                {effortOptionsForModel(model).map((opt) => (
                  <option key={opt.level} value={opt.level}>{opt.label}</option>
                ))}
              </FormSelect>
              <Button onClick={saveEffort} disabled={savingEffort || !model}>{savingEffort ? "…" : "Save"}</Button>
            </div>
          ) : (
            <span style={{ fontSize: 12, color: "var(--text2)" }}>Set by an admin</span>
          )}
        </div>
      </div>}

      {part === "developer" && <>
      <div className="lpa-set-title" style={{ marginTop: 28 }}>Speech, voice, images and search</div>
      <div className="lpa-set-intro">
        Every model runs on OpenRouter and defaults to the cheapest choice. An embedding switch only offers models with the same vector size, so existing memory and search indexes stay valid.
      </div>
      <MediaModelsPanel
        spaceId={spaceId}
        creds={creds}
        canEdit={canManage}
        current={{ sttModel: mediaModels?.stt_model, ttsModel: mediaModels?.tts_model, visionModel: mediaModels?.vision_model, embeddingModel: mediaModels?.embedding_model }}
      />

      <div className="lpa-set-title" style={{ marginTop: 28 }}>Space-wide provider keys</div>
      <div className="lpa-set-intro">
        Add OpenRouter keys for customer BYOK. The selected key is tried first; eligible failures can rotate to another saved key. Keys are encrypted in the Space vault and never shown again.
      </div>

      <div className="lpa-set-group">
        {canManage && (
          <div className="lpa-set-row" style={{ alignItems: "flex-end", flexWrap: "wrap", gap: 10 }}>
            <div style={{ minWidth: 190 }}>
              <label className="lpa-set-sub" htmlFor="byok-provider">Provider</label>
              <FormSelect id="byok-provider" value={byokProvider} disabled>
                <option value="openrouter">OpenRouter</option>
              </FormSelect>
            </div>
            <div style={{ minWidth: 150, flex: "1 1 150px" }}>
              <label className="lpa-set-sub" htmlFor="byok-label">Label (optional)</label>
              <FormInput id="byok-label" value={byokLabel} onChange={(e) => setByokLabel(e.target.value)} placeholder="e.g. Production" autoComplete="off" />
            </div>
            <div style={{ minWidth: 220, flex: "2 1 220px" }}>
              <label className="lpa-set-sub" htmlFor="byok-key">OpenRouter API key</label>
              <FormInput id="byok-key" type="password" value={byokKey} onChange={(e) => setByokKeyInput(e.target.value)} placeholder="Paste an OpenRouter key" autoComplete="off" />
            </div>
            <Button onClick={() => void addByokKey()} disabled={byokBusy || !byokKey.trim()}>{byokBusy ? "Saving…" : "Add key"}</Button>
          </div>
        )}

        {byok.map((entry) => (
          <div key={entry.provider} className="lpa-set-row lpa-set-stack" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
              <div>
                <div className="lpa-set-label">{providerLabel(entry.provider)}</div>
                <div className="lpa-set-sub">
                  {entry.keys.length === 0 ? "No key configured" : `${entry.keys.length} key${entry.keys.length === 1 ? "" : "s"} configured · automatic failover enabled`}
                </div>
              </div>
              {entry.active_key_id && <Badge color="green">Active key selected</Badge>}
            </div>
            {entry.keys.map((key) => (
              <div key={key.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 10px", borderRadius: 6, background: "var(--surface2, rgba(127,127,127,.08))" }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12.5, color: "var(--text1)" }}>{key.label || "Unnamed key"}</div>
                  <div style={{ fontSize: 11, color: "var(--text3)" }}>Secret stored in vault{key.created_at ? ` · added ${new Date(key.created_at).toLocaleDateString()}` : ""}</div>
                </div>
                {key.active ? <Badge color="green">Using</Badge> : canManage && entry.provider === "openrouter" ? <Button onClick={() => void chooseByokKey(entry.provider, key.id)} disabled={byokBusy}>Use</Button> : null}
                {canManage && <Button onClick={() => void removeByokKey(entry.provider, key.id)} disabled={byokBusy}>Remove</Button>}
              </div>
            ))}
          </div>
        ))}
      </div>
      {byokError && <div style={{ color: "#dc2626", fontSize: 12.5, marginTop: 8 }}>{byokError}</div>}
      {byokNotice && <div style={{ color: "var(--text2)", fontSize: 12.5, marginTop: 8 }}>{byokNotice}</div>}
      {isChildSpace && <>
        <div className="lpa-set-title" style={{ marginTop: 28 }}>Private adapter lifecycle</div>
        <div className="lpa-set-intro">Import an existing Space-owned adapter after documenting data rights. Training submission is unavailable. Evaluation records owner-provided results; this screen does not run or verify a benchmark.</div>
        <div className="lpa-set-group" style={{ padding: 16, display: "grid", gap: 12 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "end", flexWrap: "wrap" }}>
            <label style={{ flex: "1 1 260px", fontSize: 12 }}>Model ID
              <FormInput value={adapterModelId} onChange={e => setAdapterModelId(e.target.value)} placeholder="custom/my-adapter" autoComplete="off" />
            </label>
            <Button onClick={() => void loadAdapter()} disabled={adapterBusy || !canManage}>{adapterBusy ? "Loading…" : "Load lifecycle"}</Button>
          </div>
          {adapter && <div className="lpa-set-sub" role="status">Status: <strong>{adapter.status}</strong>{adapter.base_model ? ` · base ${adapter.base_model}` : ""}{adapter.evaluation_passed !== undefined ? ` · recorded evaluation ${adapter.evaluation_passed ? "passed" : "failed"}` : ""}</div>}
          {canManage && adapter?.status === "active" && <Button disabled={adapterBusy} onClick={async () => {
            if (!creds) return;
            setAdapterBusy(true); setAdapterError(null); setAdapterMessage(null);
            try { await updateModelConfig(spaceId, creds, adapterModelId.trim()); setAdapterMessage("Private adapter selected as this Space's default model."); }
            catch (err) { setAdapterError(err instanceof Error ? err.message : "Unable to select this adapter"); }
            finally { setAdapterBusy(false); }
          }}>Use as Space default model</Button>}
          {canManage && adapter?.status === "draft" && <>
            <label style={{ fontSize: 12 }}>Data provenance<FormInput value={adapterProvenance} onChange={e => setAdapterProvenance(e.target.value)} placeholder="Where the training data came from" /></label>
            <label style={{ fontSize: 12 }}>Intended purpose<FormInput value={adapterPurpose} onChange={e => setAdapterPurpose(e.target.value)} placeholder="What this adapter will be used for" /></label>
            <label style={{ fontSize: 12 }}>Lawful basis<FormSelect value={lawfulBasis} onChange={e => setLawfulBasis(e.target.value)}><option value="consent">Consent</option><option value="contract">Contract</option><option value="legitimate_interest">Legitimate interest</option><option value="public_data">Public data</option><option value="other">Other</option></FormSelect></label>
            <div style={{ fontSize: 12, color: "var(--text3)" }}>By selecting this action, you attest that the data is limited to this Space, affirmative consent or the selected lawful basis applies, secrets and protected content were excluded, and a deletion plan is in place.</div>
            <Button disabled={adapterBusy || adapterProvenance.trim().length < 8 || adapterPurpose.trim().length < 8} onClick={() => void adapterAction("attest_consent", { consent: { provenance: adapterProvenance, purpose: adapterPurpose, lawfulBasis, affirmativeConsent: true, crossSpaceData: false, secretsExcluded: true, protectedContentExcluded: true, deletionPlanConfirmed: true } })}>Attest data consent and exclusions</Button>
          </>}
          {canManage && adapter?.status === "consented" && <>
            <label style={{ fontSize: 12 }}>Base model (none available: adapters were Workers AI only)<FormSelect value={adapterBaseModel} onChange={e => setAdapterBaseModel(e.target.value)}><option value="">Choose a supported base model…</option>{ALLOWED_MODELS.filter(m => m.startsWith("@cf/")).map(m => <option key={m} value={m}>{MODEL_LABELS[m] ?? m}</option>)}</FormSelect></label>
            <label style={{ fontSize: 12 }}>Provider adapter ID<FormInput value={adapterId} onChange={e => setAdapterId(e.target.value)} autoComplete="off" /></label>
            <label style={{ fontSize: 12 }}>Provider evidence reference<FormInput value={providerEvidence} onChange={e => setProviderEvidence(e.target.value)} placeholder="Reference or note; not independently verified" /></label>
            <Button disabled={adapterBusy || !adapterBaseModel || adapterId.length < 2 || providerEvidence.trim().length < 8} onClick={() => void adapterAction("import_adapter", { baseModel: adapterBaseModel, loraAdapterId: adapterId, providerEvidence })}>Record existing adapter import</Button>
          </>}
          {canManage && ["imported", "evaluation_failed"].includes(adapter?.status ?? "") && <>
            <div style={{ fontSize: 12, color: "var(--text3)" }}>Evaluation examples are encrypted at rest in this Space. Saving a set does not run the adapter; evaluation scores below remain owner-attested until a verified provider runner is available.</div>
            <label style={{ fontSize: 12 }}>Versioned evaluation set (JSON)<textarea value={testSetDraft} onChange={e => setTestSetDraft(e.target.value)} rows={7} spellCheck={false} style={{ display: "block", width: "100%", marginTop: 5, fontFamily: "monospace", fontSize: 12 }} /></label>
            <Button disabled={adapterBusy || !creds} onClick={async () => {
              if (!creds) return;
              setAdapterBusy(true); setAdapterError(null); setAdapterMessage(null);
              try {
                const parsed = JSON.parse(testSetDraft) as { id: string; version: string; cases: Array<{ input: string; expected: string }> };
                await saveCustomModelTestSet(spaceId, adapterModelId.trim(), creds, parsed);
                setSavedTestSets((await listCustomModelTestSets(spaceId, adapterModelId.trim(), creds)).testSets);
                setTestSetVersion(parsed.version); setSampleCount(String(parsed.cases.length));
                setAdapterMessage("Encrypted test set saved. Evaluation still runs externally until a verified provider runner is available.");
              } catch (err) { setAdapterError(err instanceof Error ? err.message : "Invalid test set JSON"); }
              finally { setAdapterBusy(false); }
            }}>Save encrypted test set</Button>
            {savedTestSets.map(set => <div key={set.id} className="lpa-set-row"><span>{set.id} · {set.version} · {set.case_count} cases</span><Button disabled={adapterBusy || !creds} onClick={async () => {
              if (!creds) return;
              setAdapterBusy(true);
              try { await deleteCustomModelTestSet(spaceId, adapterModelId.trim(), creds, set.id); setSavedTestSets((await listCustomModelTestSets(spaceId, adapterModelId.trim(), creds)).testSets); }
              catch (err) { setAdapterError(err instanceof Error ? err.message : "Unable to delete test set"); }
              finally { setAdapterBusy(false); }
            }}>Delete</Button></div>)}
            <div style={{ fontSize: 12, color: "var(--text3)" }}>Enter results from an evaluation you ran externally. These owner-attested values will gate activation but are not verified by Naelao.</div>
            <label style={{ fontSize: 12 }}>Versioned test-set ID<FormInput value={testSetVersion} onChange={e => setTestSetVersion(e.target.value)} /></label>
            <label style={{ fontSize: 12 }}>Sample count<FormInput type="number" min="1" max="10000" value={sampleCount} onChange={e => setSampleCount(e.target.value)} /></label>
            <label style={{ fontSize: 12 }}>Score and required threshold<FormInput type="number" min="0" max="1" step="0.01" value={evaluationScore} onChange={e => setEvaluationScore(e.target.value)} /><FormInput type="number" min="0" max="1" step="0.01" value={evaluationThreshold} onChange={e => setEvaluationThreshold(e.target.value)} /></label>
            <Button disabled={adapterBusy || !testSetVersion || !adapter?.base_model} onClick={() => void adapterAction("record_evaluation", { evaluation: { baseModel: adapter?.base_model, testSetVersion, sampleCount: Number(sampleCount), score: Number(evaluationScore), threshold: Number(evaluationThreshold) } })}>Record owner-run evaluation</Button>
          </>}
          {canManage && adapter?.status === "evaluated" && <Button disabled={adapterBusy} onClick={() => void adapterAction("approve_activation")}>Approve activation</Button>}
          {canManage && adapter?.status === "active" && adapter.previous_active_model_id && <Button disabled={adapterBusy} onClick={() => void adapterAction("rollback")}>Roll back to previous adapter</Button>}
          {canManage && ["active", "evaluated", "evaluation_failed", "imported", "consented"].includes(adapter?.status ?? "") && <Button disabled={adapterBusy} onClick={() => void adapterAction("revoke")}>Revoke adapter</Button>}
          {canManage && adapter && adapter.status !== "deleted" && <Button disabled={adapterBusy} onClick={() => {
            if (window.confirm("Delete this adapter lifecycle record and remove its inference manifest? This cannot be undone.")) void adapterAction("delete");
          }}>Delete adapter record</Button>}
          {adapterError && <div role="alert" style={{ color: "#dc2626", fontSize: 12.5 }}>{adapterError}</div>}
          {adapterMessage && <div role="status" style={{ color: "var(--text2)", fontSize: 12.5 }}>{adapterMessage}</div>}
          {!canManage && <div className="lpa-set-sub">Only Space owners and admins can manage private adapters.</div>}
        </div>
      </>}
      </>}
      {!canManage && (
        <div className="lpa-set-sub" style={{ padding: "8px 0" }}>Only Space owners and admins can change these.</div>
      )}
    </div>
  );
}

// ── Personal ─────────────────────────────────────────────────────────────────

function PersonalTab({
  part,
  me,
  customerBilling,
  customerBillingError,
  session,
  productSlug,
  productSpaceId,
  restoreSpaceId,
  signOut,
  router,
}: {
  part: "account" | "billing" | "privacy";
  me: ProductUserMe | null;
  customerBilling: ProductUserBillingStatus | null;
  customerBillingError: boolean;
  session: { end_user_id: string } | null;
  productSlug: string;
  productSpaceId: string;
  restoreSpaceId: string;
  signOut: () => Promise<void>;
  router: ReturnType<typeof useRouter>;
}) {
  const [confirming, setConfirming] = React.useState(false);
  const [confirmText, setConfirmText] = React.useState("");
  const [deleting, setDeleting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [signOutError, setSignOutError] = React.useState<string | null>(null);
  const [signingOut, setSigningOut] = React.useState(false);
  const [language, setLanguage] = React.useState(me?.preferred_language ?? "");
  const [savingLanguage, setSavingLanguage] = React.useState(false);
  const [languageMessage, setLanguageMessage] = React.useState<string | null>(null);
  const [exportingData, setExportingData] = React.useState(false);
  const [exportMessage, setExportMessage] = React.useState<string | null>(null);
  const [restoreSnapshots, setRestoreSnapshots] = React.useState<ProductUserMicroAppArchiveSnapshot[]>([]);
  const [restoreFileName, setRestoreFileName] = React.useState<string | null>(null);
  const [restoreIgnoredCount, setRestoreIgnoredCount] = React.useState(0);
  const [restorePreview, setRestorePreview] = React.useState<ProductUserMicroAppArchivePreview | null>(null);
  const [restoreBusy, setRestoreBusy] = React.useState(false);
  const [restoreMessage, setRestoreMessage] = React.useState<string | null>(null);
  const [productInbox, setProductInbox] = React.useState<ProductUserInboxNotification[]>([]);
  const [productInboxLoading, setProductInboxLoading] = React.useState(true);
  const [productInboxLoadingMore, setProductInboxLoadingMore] = React.useState(false);
  const [productInboxNextCursor, setProductInboxNextCursor] = React.useState<string | null>(null);
  const [productInboxError, setProductInboxError] = React.useState<string | null>(null);
  const [markingInboxId, setMarkingInboxId] = React.useState<string | null>(null);
  const creds = useSessionCredentials();

  React.useEffect(() => {
    setRestoreSnapshots([]);
    setRestorePreview(null);
    setRestoreFileName(null);
    setRestoreIgnoredCount(0);
    setRestoreMessage(null);
  }, [restoreSpaceId, creds?.endUserId]);

  React.useEffect(() => {
    let cancelled = false;
    const sessionToken = creds?.sessionToken;
    const endUserId = creds?.endUserId;
    if (!sessionToken || !endUserId) { setProductInboxLoading(false); return; }
    setProductInboxLoading(true);
    setProductInboxError(null);
    void listMyProductInbox(productSpaceId, { sessionToken, endUserId })
      .then((page) => { if (!cancelled) { setProductInbox(page.data); setProductInboxNextCursor(page.next_cursor ?? null); } })
      .catch((err) => { if (!cancelled) setProductInboxError(err instanceof Error ? err.message : "Could not load payment notices."); })
      .finally(() => { if (!cancelled) setProductInboxLoading(false); });
    return () => { cancelled = true; };
  }, [productSpaceId, creds?.sessionToken, creds?.endUserId]);

  React.useEffect(() => setLanguage(me?.preferred_language ?? ""), [me?.preferred_language]);

  async function saveLanguage() {
    if (!creds) return;
    setSavingLanguage(true);
    setLanguageMessage(null);
    try {
      await updateMe(productSpaceId, creds, { preferred_language: language.trim() || null });
      setLanguageMessage("Language preference saved.");
    } catch (err) {
      setLanguageMessage(err instanceof Error ? err.message : "Could not save language preference.");
    } finally { setSavingLanguage(false); }
  }

  async function downloadMyData() {
    if (!creds) return;
    setExportingData(true);
    setExportMessage(null);
    try {
      const data = await exportMyProductData(productSpaceId, creds);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const safeSlug = productSlug.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80) || "product";
      link.href = url;
      link.download = `naelao-${safeSlug}-my-data-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportMessage("Your data export was downloaded. Your account was not changed.");
    } catch (err) {
      const status = (err as { status?: unknown } | null)?.status;
      setExportMessage(status === 413
        ? "This export exceeds the current download limit. No partial export was returned; contact the product owner for help."
        : status === 401 || status === 403
          ? "Your session could not authorize the export. Sign in again and retry."
          : err instanceof Error ? err.message : "Could not download your data export.");
    } finally {
      setExportingData(false);
    }
  }

  async function readMyDataArchive(file: File | undefined) {
    setRestorePreview(null);
    setRestoreSnapshots([]);
    setRestoreFileName(null);
    setRestoreMessage(null);
    setRestoreIgnoredCount(0);
    if (!file || !creds) return;
    if (file.size > 10 * 1024 * 1024) {
      setRestoreMessage("This file exceeds the 10 MiB import limit.");
      return;
    }
    try {
      const value: unknown = JSON.parse(await file.text());
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("The file is not a supported export.");
      const archive = value as Record<string, unknown>;
      const profile = archive.profile && typeof archive.profile === "object" ? archive.profile as Record<string, unknown> : null;
      if (archive.export_version !== "3" || profile?.end_user_id !== creds.endUserId || !Array.isArray(archive.micro_app_archives))
        throw new Error("Choose a version 3 data export for the signed-in account.");
      const candidates = archive.micro_app_archives.filter((item): item is ProductUserMicroAppArchiveSnapshot => {
        if (!item || typeof item !== "object" || Array.isArray(item)) return false;
        const scope = (item as { scope?: unknown }).scope;
        return Boolean(scope && typeof scope === "object" && !Array.isArray(scope)
          && (scope as Record<string, unknown>).userId === creds.endUserId
          && (scope as Record<string, unknown>).spaceId === restoreSpaceId);
      });
      const ignored = archive.micro_app_archives.length - candidates.length;
      setRestoreSnapshots(candidates);
      setRestoreIgnoredCount(ignored);
      setRestoreFileName(file.name);
      setRestoreMessage(candidates.length
        ? `Found ${candidates.length} personal app snapshot${candidates.length === 1 ? "" : "s"} for this Space. Preview them before restoring.`
        : "This export has no personal app snapshots for this Space. Other Spaces were left untouched.");
    } catch (err) {
      setRestoreMessage(err instanceof Error ? err.message : "Could not read this export.");
    }
  }

  async function previewMyDataRestore() {
    if (!creds || restoreSnapshots.length === 0) return;
    setRestoreBusy(true); setRestoreMessage(null); setRestorePreview(null);
    try {
      const preview = await previewMyProductMicroAppArchives(restoreSpaceId, creds, restoreSnapshots);
      setRestorePreview(preview);
      setRestoreMessage("Preview is ready. Existing rows will be preserved; only missing rows can be added.");
    } catch (err) {
      setRestoreMessage(err instanceof Error ? err.message : "Could not preview this restore.");
    } finally { setRestoreBusy(false); }
  }

  async function applyMyDataRestore() {
    if (!creds || !restorePreview) return;
    setRestoreBusy(true); setRestoreMessage(null);
    try {
      const result = await restoreMyProductMicroAppArchives(restoreSpaceId, creds, restorePreview.preview_id, restoreSnapshots);
      const inserted = result.results.reduce((sum, item) => sum + item.inserted_rows, 0);
      const preserved = result.results.reduce((sum, item) => sum + item.preserved_rows, 0);
      setRestoreMessage(`Restore ${result.replayed ? "replayed" : "completed"}: ${inserted} rows added, ${preserved} existing rows preserved. No app code or access grants were restored.`);
      setRestorePreview(null);
    } catch (err) {
      setRestoreMessage(err instanceof Error ? err.message : "Could not apply this restore. Preview again before retrying.");
    } finally { setRestoreBusy(false); }
  }

  async function markProductInboxRead(notificationId: string) {
    if (!creds) return;
    setMarkingInboxId(notificationId);
    setProductInboxError(null);
    try {
      await markMyProductInboxNotificationRead(productSpaceId, creds, notificationId);
      const readAt = new Date().toISOString();
      setProductInbox((current) => current.map((item) => item.id === notificationId
        ? { ...item, status: "read", read_at: item.read_at ?? readAt }
        : item));
    } catch (err) {
      setProductInboxError(err instanceof Error ? err.message : "Could not mark this notice as read.");
    } finally { setMarkingInboxId(null); }
  }

  async function loadOlderProductInbox() {
    if (!creds || !productInboxNextCursor) return;
    setProductInboxLoadingMore(true);
    setProductInboxError(null);
    try {
      const page = await listMyProductInbox(productSpaceId, creds, { cursor: productInboxNextCursor });
      setProductInbox((current) => [...current, ...page.data]);
      setProductInboxNextCursor(page.next_cursor ?? null);
    } catch (err) {
      setProductInboxError(err instanceof Error ? err.message : "Could not load older payment notices.");
    } finally { setProductInboxLoadingMore(false); }
  }

  async function handleSignOut() {
    setSigningOut(true);
    setSignOutError(null);
    try {
      await signOut();
      router.replace(`/p/${productSlug}`);
    } catch (err) {
      setSignOutError(err instanceof Error ? err.message : "Could not sign out. Try again.");
    } finally {
      setSigningOut(false);
    }
  }

  async function handleDelete() {
    if (!creds) return;
    setDeleting(true);
    setError(null);
    try {
      await deleteMe(productSpaceId, creds);
      try {
        await signOut();
      } catch {
        setError("Account deleted, but this browser could not complete sign-out. Retry sign out.");
        setDeleting(false);
        return;
      }
      router.replace(`/p/${productSlug}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete account");
      setDeleting(false);
    }
  }

  return (
    <div>
      {part === "account" && <div className="lpa-set-group">
        <div className="lpa-set-row lpa-set-stack" style={{ flexDirection: "column", alignItems: "stretch", gap: 8 }}>
          <div>
            <div className="lpa-set-label">Preferred response language</div>
            <div className="lpa-set-sub">Use a language tag such as en, fr, or sw-KE. Leave blank to follow each message.</div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <FormInput aria-label="Preferred response language" value={language} onChange={(e) => setLanguage(e.target.value)} placeholder="en" />
            <button className="lpa-btn lpa-btn-sm" type="button" disabled={savingLanguage} onClick={() => void saveLanguage()}>{savingLanguage ? "Saving…" : "Save"}</button>
          </div>
          {languageMessage && <div className="lpa-set-sub" role="status">{languageMessage}</div>}
        </div>
        <div className="lpa-set-row">
          <div>
            <div className="lpa-set-label">Signed in as</div>
            <div className="lpa-set-sub">{me?.email ?? session?.end_user_id}</div>
          </div>
          <Badge color={me?.email_verified ? "green" : "amber"}>{me?.email_verified ? "Verified" : "Unverified"}</Badge>
        </div>
        <div className="lpa-set-row">
          <div><div className="lpa-set-label">Session</div></div>
          <button className="lpa-btn lpa-btn-sm" type="button" disabled={signingOut} onClick={() => void handleSignOut()}>{signingOut ? "Signing out…" : "Sign out"}</button>
        </div>
        {signOutError && <div role="alert" style={{ color: "#dc2626", fontSize: 12.5 }}>{signOutError}</div>}
      </div>}
      {part === "billing" && <div className="lpa-set-group">
        <div className="lpa-set-row" style={{ alignItems: "flex-start" }}>
          <div style={{ flex: 1 }}>
            <div className="lpa-set-label">Product subscription</div>
            {customerBillingError ? (
              <div className="lpa-set-sub" role="status">Subscription status is temporarily unavailable.</div>
            ) : customerBilling?.subscription ? (
              <>
                <div className="lpa-set-sub">Plan: {customerBilling.subscription.plan_tier ?? "unknown"} · Status: {customerBilling.subscription.status}</div>
                {customerBilling.subscription.current_period_end && <div className="lpa-set-sub">Current period ends {new Date(customerBilling.subscription.current_period_end).toLocaleDateString()}</div>}
                {(customerBilling.dispatches.length > 0 || customerBilling.notifications.length > 0) && (
                  <div style={{ display: "grid", gap: 5, marginTop: 8 }}>
                    <div className="lpa-set-sub">Payment notice progress. Queue handoff, provider acceptance, and inbox delivery are separate steps:</div>
                    {customerBilling.dispatches.map((item, index) => (
                      <div className="lpa-set-sub" key={`dispatch:${item.updated_at}:${index}`}>
                        {item.status === "pending" ? "Payment notice is waiting in the dispatch queue" : item.status === "leased" ? "Payment notice dispatch is in progress" : "Payment notice was handed to the delivery queue"}
                        {item.attempt_count > 1 ? ` · ${item.attempt_count} dispatch attempts` : ""}
                        {` · ${new Date(item.updated_at).toLocaleString()}`}
                      </div>
                    ))}
                    {customerBilling.notifications.map((item, index) => (
                      <div className="lpa-set-sub" key={`${item.last_attempt_at}:${index}`}>
                        {item.provider_outcome === "provider_accepted" ? "Email provider accepted" : item.provider_outcome === "provider_rejected" ? "Email provider rejected" : "Email request outcome is unclear"}
                        {item.attempt_count > 1 ? ` · ${item.attempt_count} attempts` : ""}
                        {` · ${new Date(item.last_attempt_at).toLocaleString()}`}
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="lpa-set-sub">No paid product subscription is recorded.</div>
            )}
          </div>
        </div>
        <div className="lpa-set-row lpa-set-stack" style={{ flexDirection: "column", alignItems: "flex-start", gap: 8 }}>
          <div className="lpa-set-label">Payment notices</div>
          <div className="lpa-set-sub">Private notices about payment failures for your account. Email provider acceptance is shown separately below and does not confirm inbox delivery.</div>
          {productInboxLoading ? <div className="lpa-set-sub">Loading payment notices…</div>
            : productInboxError ? <div className="lpa-set-sub" role="alert">Could not load payment notices: {productInboxError}</div>
              : productInbox.length === 0 ? <div className="lpa-set-sub">No payment notices.</div>
                : productInbox.map((item) => (
                  <div key={item.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, width: "100%" }}>
                    <div>
                      <div className="lpa-set-label">{item.title}</div>
                      <div className="lpa-set-sub">{item.body}</div>
                      <div className="lpa-set-sub">{new Date(item.created_at).toLocaleString()}</div>
                    </div>
                    {item.status === "unread" && <button className="lpa-btn lpa-btn-sm" type="button" disabled={markingInboxId === item.id} onClick={() => void markProductInboxRead(item.id)}>
                      {markingInboxId === item.id ? "Saving…" : "Mark read"}
                    </button>}
                  </div>
                ))}
          {productInboxNextCursor && <button className="lpa-btn lpa-btn-sm" type="button" disabled={productInboxLoadingMore} onClick={() => void loadOlderProductInbox()}>
            {productInboxLoadingMore ? "Loading…" : "Load older notices"}
          </button>}
          {productInboxError && !productInboxLoading && productInbox.length > 0 && <div className="lpa-set-sub" role="alert">{productInboxError}</div>}
        </div>
      </div>}
      {part === "privacy" && <>
      <div className="lpa-set-group">
        <div className="lpa-set-row lpa-set-stack" style={{ flexDirection: "column", alignItems: "flex-start", gap: 8 }}>
          <div>
            <div className="lpa-set-label">Download my data</div>
            <div className="lpa-set-sub">Download a private JSON copy of your available profile, conversations, preferences, billing summaries, and supported app data.</div>
          </div>
          <button className="lpa-btn lpa-btn-sm" type="button" disabled={!creds || exportingData} onClick={() => void downloadMyData()}>
            {exportingData ? "Preparing export…" : "Download my data"}
          </button>
          {exportMessage && <div className="lpa-set-sub" role="status" aria-live="polite">{exportMessage}</div>}
        </div>
        <div className="lpa-set-row lpa-set-stack" style={{ flexDirection: "column", alignItems: "flex-start", gap: 8 }}>
          <div>
            <div className="lpa-set-label">Restore personal app data</div>
            <div className="lpa-set-sub">Choose a version 3 export for this signed-in account. Preview checks the same Space, user and currently active installation. Restore adds missing rows and preserves existing data; it does not reinstall apps or restore code, grants or access.</div>
          </div>
          <input type="file" accept="application/json,.json" disabled={!creds || restoreBusy}
            onChange={event => void readMyDataArchive(event.currentTarget.files?.[0])} aria-label="Choose a personal data export" />
          {restoreFileName && <div className="lpa-set-sub">Selected: {restoreFileName}{restoreIgnoredCount > 0 ? ` · ${restoreIgnoredCount} snapshot(s) for other Spaces or identities will be ignored` : ""}</div>}
          {restoreSnapshots.length > 0 && <button className="lpa-btn lpa-btn-sm" type="button" disabled={!creds || restoreBusy}
            onClick={() => void previewMyDataRestore()}>{restoreBusy ? "Working…" : "Preview restore"}</button>}
          {restorePreview && <div style={{ display: "grid", gap: 6, width: "100%" }}>
            <div className="lpa-set-sub">Preview expires {new Date(restorePreview.expires_at).toLocaleString()}. Existing rows are preserved.</div>
            {restorePreview.results.map(item => <div className="lpa-set-sub" key={`${item.installation_id}:${item.app_id}`}>
              {item.app_id} · installation {item.installation_id}: {item.would_insert_rows} rows to add, {item.would_preserve_rows} rows already present
            </div>)}
            <button className="lpa-btn lpa-btn-sm" type="button" disabled={!creds || restoreBusy}
              onClick={() => void applyMyDataRestore()}>{restoreBusy ? "Restoring…" : "Restore these rows"}</button>
          </div>}
          {restoreMessage && <div className="lpa-set-sub" role="status" aria-live="polite">{restoreMessage}</div>}
        </div>
      </div>
      <div className="lpa-set-group lpa-danger">
        <div className="lpa-set-row lpa-set-stack" style={{ flexDirection: "column", alignItems: "flex-start", gap: 8 }}>
          <div>
            <div className="lpa-set-label">Delete account</div>
            <div className="lpa-set-sub">
              Permanently erases your sessions, saved conversations, and preferences. This cannot be undone.
            </div>
          </div>
          {!confirming ? (
            <button
              className="lpa-btn lpa-btn-sm"
              type="button"
              style={{ color: "#dc2626", borderColor: "#dc2626" }}
              onClick={() => setConfirming(true)}
            >
              Delete my account
            </button>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, width: "100%", maxWidth: 320 }}>
              <label style={{ fontSize: 12.5, color: "var(--text2)" }}>Type DELETE to confirm</label>
              <FormInput type="text" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} />
              {error && <div style={{ color: "#dc2626", fontSize: 12.5 }}>{error}</div>}
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  className="lpa-btn lpa-btn-sm"
                  type="button"
                  disabled={confirmText !== "DELETE" || deleting}
                  style={{ color: "#dc2626", borderColor: "#dc2626" }}
                  onClick={() => void handleDelete()}
                >
                  {deleting ? "Deleting…" : "Confirm delete"}
                </button>
                <button className="lpa-btn lpa-btn-sm" type="button" onClick={() => { setConfirming(false); setConfirmText(""); setError(null); }}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      </>}
    </div>
  );
}

// ── Live plan controls (replace the legacy @naelao/ui Badge/Button/FormInput/FormSelect/Toggle) ──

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

function Toggle({ on, onChange, disabled, label }: { on: boolean; onChange: (next: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <label className="lpa-switch">
      <input type="checkbox" role="switch" aria-label={label} checked={on} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span aria-hidden="true" />
    </label>
  );
}
