"use client";

// Space-owner model credentials. Values are posted once to the vault and are never rendered
// back into the application; metadata supports multiple independently rotatable keys/provider.

import * as React from "react";
import { Button, Badge, FormInput, useToast, Toast } from "@naelao/ui";
import { userFacingErrorMessage } from "../lib/user-facing-errors";
import {
  getByokStatus,
  setByokKey,
  selectByokKey,
  deleteByokKey,
  getOpenRouterModels,
  activateOpenRouterModel,
  getShellManifest,
  setUseOwnOpenRouterKey,
  type ByokProviderStatus,
  type OpenRouterModelCandidate,
  type OpenRouterModelRecommendation,
  type SessionCredentials,
} from "@/lib/api";

const PROVIDERS = [
  { id: "openrouter", label: "OpenRouter", hint: "Use an OpenRouter API key. Model availability will be checked against the connected account." },
] as const;

function providerLabel(provider: string): string {
  return PROVIDERS.find((item) => item.id === provider)?.label ?? provider;
}

/** Space setting "Use my own OpenRouter key (BYOK)". Default off: the plan's included models run
 * on Naelao's connection and use plan credits. On: every OpenRouter call uses the Space's key. */
export function OpenRouterKeyToggle({ enabled, hasKey, canEdit, busy, onChange }: {
  enabled: boolean; hasKey: boolean; canEdit: boolean; busy: boolean; onChange: (next: boolean) => void;
}) {
  return (
    <div className="settings-block" style={{ display: "grid", gap: 6 }}>
      <label className="settings-row" style={{ alignItems: "center", gap: 8 }}>
        <input type="checkbox" role="switch" aria-label="Use my own OpenRouter key (BYOK)" checked={enabled}
          disabled={!canEdit || busy} onChange={(event) => onChange(event.target.checked)} />
        <span className="settings-row-label">Use my own OpenRouter key (BYOK)</span>
      </label>
      <p className="settings-row-sub">
        {enabled
          ? "All OpenRouter calls for this Space use your key. Nothing is charged to your plan credits; OpenRouter bills your account."
          : "Off: your plan's included models run on Naelao's connection and use your plan credits. Models outside the plan always need your own key."}
      </p>
      {enabled && !hasKey && (
        <p role="alert" className="settings-row-sub" style={{ color: "var(--amber, #b45309)" }}>
          Add your OpenRouter key below. Until you do, this Space cannot run OpenRouter models. Turn this setting off to use the plan's included models.
        </p>
      )}
    </div>
  );
}

export function ByokKeysPanel({
  spaceId,
  creds,
  canEdit,
}: {
  spaceId: string;
  creds: SessionCredentials;
  canEdit: boolean;
}) {
  const { toast, show } = useToast();
  const [status, setStatus] = React.useState<ByokProviderStatus[]>([]);
  const [models, setModels] = React.useState<OpenRouterModelCandidate[]>([]);
  const [activeModel, setActiveModel] = React.useState<string | null>(null);
  const [recommendations, setRecommendations] = React.useState<OpenRouterModelRecommendation[]>([]);
  const [provider, setProvider] = React.useState<string>(PROVIDERS[0].id);
  const [label, setLabel] = React.useState("");
  const [keyInput, setKeyInput] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [modelsError, setModelsError] = React.useState<string | null>(null);
  const [useOwnKey, setUseOwnKey] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    getShellManifest(spaceId, creds).then((manifest) => { if (!cancelled) setUseOwnKey(manifest.use_own_openrouter_key === true); }).catch(() => undefined);
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spaceId]);

  async function changeUseOwnKey(next: boolean) {
    setBusy(true);
    try {
      const saved = await setUseOwnOpenRouterKey(spaceId, creds, next);
      setUseOwnKey(saved.use_own_openrouter_key);
      show(next ? "OpenRouter calls now use your own key." : "OpenRouter calls now use the plan's included connection.");
    } catch (err) {
      show(userFacingErrorMessage(err, undefined, "Couldn't change that setting."));
    } finally {
      setBusy(false);
    }
  }

  const refreshModels = React.useCallback(async () => {
    setModelsError(null);
    try {
      const result = await getOpenRouterModels(spaceId, creds);
      setModels(result.models ?? []);
      setActiveModel(result.active_model ?? null);
      setRecommendations(result.recommendations ?? []);
      if (result.configured && result.availability_note) setModelsError(result.availability_note);
    } catch {
      setModels([]);
      setRecommendations([]);
      setModelsError("OpenRouter model inventory is unavailable. The saved key remains in the vault; try refreshing later.");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spaceId]);

  const refresh = React.useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const nextStatus = await getByokStatus(spaceId, creds);
      setStatus(nextStatus);
      if (nextStatus.some(item => item.provider === "openrouter" && item.keys.length > 0)) await refreshModels();
      else { setModels([]); setRecommendations([]); }
    } catch {
      setLoadError("Couldn't load the saved provider keys. Try refreshing this section.");
    } finally {
      setLoading(false);
    }
    // Session credentials are stable for this mounted settings surface.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spaceId, refreshModels]);

  React.useEffect(() => { void refresh(); }, [refresh]);

  async function add() {
    const value = keyInput.trim();
    if (!value) return;
    setBusy(true);
    try {
      await setByokKey(spaceId, creds, provider, value, label);
      setKeyInput("");
      setLabel("");
      show(`${providerLabel(provider)} key saved and selected as preferred.`);
      await refresh();
    } catch (err) {
      show(userFacingErrorMessage(err, undefined, "Couldn't save the provider key."));
    } finally {
      setBusy(false);
    }
  }

  async function select(providerId: string, keyId: string) {
    setBusy(true);
    try {
      await selectByokKey(spaceId, creds, providerId, keyId);
      show("Preferred key updated.");
      await refresh();
    } catch (err) {
      show(userFacingErrorMessage(err, undefined, "Couldn't select that key."));
    } finally {
      setBusy(false);
    }
  }

  async function remove(providerId: string, keyId: string) {
    setBusy(true);
    try {
      await deleteByokKey(spaceId, creds, providerId, keyId);
      show("Provider key removed.");
      await refresh();
    } catch (err) {
      show(userFacingErrorMessage(err, undefined, "Couldn't remove the provider key."));
    } finally {
      setBusy(false);
    }
  }

  async function activate(model: string) {
    if (!window.confirm("Test this model with your selected OpenRouter key and activate it? Naelao will send only a fixed 'Reply with OK.' check limited to one generated token. OpenRouter may charge this provider key for the request.")) return;
    setBusy(true);
    try {
      await activateOpenRouterModel(spaceId, creds, model);
      setActiveModel(model);
      show("The selected key accepted the bounded test request and the model was activated.");
    } catch (err) {
      show(userFacingErrorMessage(err, undefined, "Couldn't activate that model."));
    } finally {
      setBusy(false);
    }
  }

  const plannerEligible = (item: OpenRouterModelCandidate) => item.contextLength !== undefined
    && item.contextLength >= 200_000
    && item.inputModalities?.includes("text") === true
    && item.outputModalities?.includes("text") === true
    && item.supportedParameters?.includes("tools") === true;

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <OpenRouterKeyToggle enabled={useOwnKey} hasKey={status.some((item) => item.provider === "openrouter" && item.keys.length > 0)} canEdit={canEdit} busy={busy} onChange={(next) => void changeUseOwnKey(next)} />
      <p className="settings-row-sub">Add one or more OpenRouter keys. The selected key is tried first; eligible failures can rotate to another saved key.</p>
      {canEdit && (
        <div className="settings-block" style={{ display: "grid", gap: 8 }}>
          <label className="settings-row-sub" htmlFor="byok-provider">Provider</label>
          <select id="byok-provider" value={provider} onChange={(event) => setProvider(event.target.value)} style={{ background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 10px" }}>
            {PROVIDERS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
          <p className="settings-row-sub">{PROVIDERS.find((item) => item.id === provider)?.hint}</p>
          <FormInput aria-label="Key label" placeholder="Label (optional, e.g. Production)" value={label} onChange={(event) => setLabel(event.target.value)} autoComplete="off" />
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <FormInput aria-label="Provider API key" placeholder={`Paste a ${providerLabel(provider)} API key`} value={keyInput} onChange={(event) => setKeyInput(event.target.value)} type="password" autoComplete="new-password" style={{ flex: 1 }} />
            <Button size="sm" onClick={() => void add()} disabled={busy || !keyInput.trim()}>{busy ? "Saving…" : "Add key"}</Button>
          </div>
        </div>
      )}

      {loading ? <p style={{ color: "var(--text3)", fontSize: 13 }}>Loading provider keys…</p> : null}
      {loadError ? <p role="alert" style={{ color: "var(--text3)", fontSize: 13 }}>{loadError}</p> : null}
      {!loading && status.map((item) => (
        <div key={item.provider} className="settings-block" style={{ display: "grid", gap: 8 }}>
          <div className="settings-row-label">{providerLabel(item.provider)} <Badge color={item.keys.length ? "green" : "amber"}>{item.keys.length ? `${item.keys.length} key${item.keys.length === 1 ? "" : "s"}` : "Included models use Naelao"}</Badge></div>
          {item.keys.map((entry) => (
            <div key={entry.id} className="settings-row" style={{ alignItems: "center", gap: 8 }}>
              <span style={{ minWidth: 0, flex: 1, overflow: "hidden", textOverflow: "ellipsis" }}>{entry.label || "Unnamed key"}</span>
              {entry.active ? <Badge color="green">Preferred</Badge> : canEdit && item.provider === "openrouter" ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => void select(item.provider, entry.id)}>Use first</Button> : null}
              {canEdit ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => void remove(item.provider, entry.id)}>Remove</Button> : null}
            </div>
          ))}
        </div>
      ))}
      {!canEdit && <p style={{ fontSize: 11.5, color: "var(--text3)" }}>Only the owner or an admin can change these keys.</p>}
      {models.length > 0 && <details className="settings-block">
        <summary className="settings-row-label">OpenRouter catalog ({models.length} models)</summary>
        <div className="settings-block" style={{ display: "grid", gap: 8 }}>
          <div className="settings-row-label">Catalog-based recommendations</div>
          <p className="settings-row-sub">Shortlists use published provider metadata. Activation also sends an owner-confirmed, fixed one-token test request using the selected Space key. No conversation content or fallback key is sent.</p>
          {recommendations.map((item) => <div key={item.category} className="settings-row-sub"><strong>{item.label}</strong> — {item.candidates.map(model => model.name).join(", ")}<br />{item.evidence}</div>)}
        </div>
        <p className="settings-row-sub">The public catalog does not prove key access. Activation tests the exact key/model pair with your confirmation; the provider may charge your key.</p>
        <div style={{ display: "grid", gap: 5, maxHeight: 280, overflow: "auto" }}>
          {models.slice(0, 100).map((item) => <div key={item.id} className="settings-row-sub" style={{ display: "flex", alignItems: "center", gap: 8 }}><span style={{ flex: 1 }}>{item.name} <span style={{ opacity: 0.7 }}>({item.id})</span>{item.contextLength ? ` · ${item.contextLength.toLocaleString()} context` : ""}</span>{canEdit && plannerEligible(item) ? <Button size="sm" variant="secondary" disabled={busy || activeModel === item.model} onClick={() => void activate(item.model)}>{activeModel === item.model ? "Active" : "Test & activate"}</Button> : null}</div>)}
        </div>
      </details>}
      {modelsError && <p role="status" className="settings-row-sub">{modelsError}</p>}
      <p style={{ fontSize: 11.5, color: "var(--text3)" }}>Keys are encrypted in the Space vault and never shown again. Previously saved Gemini or Groq keys can be removed below; new BYOK keys use OpenRouter.</p>
      <Toast toast={toast} />
    </div>
  );
}
