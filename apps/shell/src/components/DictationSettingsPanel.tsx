"use client";

import * as React from "react";
import { getSttSettings, setSttModel, type SessionCredentials, type SttSettings } from "@/lib/api";

const FALLBACK_TEXT: Record<string, string> = {
  not_in_plan: "The saved dictation model is not included in your plan, so the plan default is used.",
  unknown_model: "The saved dictation model no longer exists, so the plan default is used.",
};
const WINDOW_LABEL = { hour: "Last hour", day: "Today", week: "Last 7 days" } as const;
const minutes = (seconds: number) => `${Math.round(seconds / 60)} min`;
const perHour = (usdPerSecond: number) => `$${(usdPerSecond * 3600).toFixed(usdPerSecond * 3600 < 0.1 ? 3 : 2)}/h`;

/** Space setting: which speech-to-text model the mic button uses, chosen from the plan's list, with the plan's dictation caps. */
export function DictationSettingsPanel({ spaceId, creds, canEdit }: { spaceId: string; creds: SessionCredentials; canEdit: boolean }) {
  const [settings, setSettings] = React.useState<SttSettings | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    try { setSettings(await getSttSettings(spaceId, creds)); setError(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load dictation settings."); }
  }, [spaceId, creds]);
  React.useEffect(() => { void load(); }, [load]);

  async function choose(model: string) {
    setBusy(true); setError(null);
    try { await setSttModel(spaceId, creds, model === settings?.default_model ? null : model); await load(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save the dictation model."); }
    finally { setBusy(false); }
  }

  if (!settings) return error ? <p role="alert" className="settings-row-sub">{error}</p> : <p className="settings-row-sub">Loading dictation settings…</p>;
  return (
    <div className="settings-block" style={{ display: "grid", gap: 8 }}>
      <label className="settings-row-sub" htmlFor="stt-model">Dictation model</label>
      <select id="stt-model" value={settings.effective_model} disabled={!canEdit || busy} onChange={(event) => void choose(event.target.value)}
        style={{ background: "var(--surface2)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 10px" }}>
        {settings.models.map((model) => (
          <option key={model.id} value={model.id}>
            {model.label}{model.isDefault ? " (default)" : ""} · {model.billing === "second" ? perHour(model.usdPerSecond) : "per token"}
          </option>
        ))}
      </select>
      <p className="settings-row-sub">
        The mic button transcribes with this model. {settings.use_own_openrouter_key ? "Your own OpenRouter key pays for it." : "It runs on Naelao's connection and counts against your plan's dictation limits."}
      </p>
      {settings.fallback_reason && <p role="status" className="settings-row-sub">{FALLBACK_TEXT[settings.fallback_reason] ?? "The plan default is used."}</p>}
      {settings.usage && (
        <ul className="settings-row-sub" style={{ margin: 0, paddingLeft: 18 }}>
          {settings.usage.usage.map((row) => (
            <li key={row.window}>{WINDOW_LABEL[row.window]}: {minutes(row.used)} of {minutes(row.limit)}{settings.usage?.overage ? " (overage allowed)" : ""}</li>
          ))}
        </ul>
      )}
      {error && <p role="alert" className="settings-row-sub" style={{ color: "var(--amber, #b45309)" }}>{error}</p>}
    </div>
  );
}
