"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import type { AssistantVoicePreferences } from "@naelao/agent-sdk";
import { getAssistantVoice, getSttSettings, saveAssistantVoice, setSttModel } from "@/lib/api";
import { Button, Failed, Field, Input, Loading, More, Row, Rows, Select, Switch, TextArea, useFeedback, useLoad } from "../../../kit";
import { Problem, useAct, type Where } from "../common";

const notCloudflare = (model: string) => !/(^|\/)(cloudflare\/|@cf\/)/.test(model);

export function Voice({ canManage, onChange, ...where }: Where & { canManage: boolean; onChange: () => Promise<void> }) {
  const { spaceId, session, projectId } = where;
  const { data, error, reload, setData } = useLoad(() => getAssistantVoice(spaceId, session, projectId), [spaceId, session, projectId]);
  const [draft, setDraft] = React.useState<AssistantVoicePreferences | null>(null);
  React.useEffect(() => { if (data) setDraft(data.preferences); }, [data]);
  const { busy, error: problem, act } = useAct();
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data || !draft) return <Loading rows={3} />;
  const may = canManage || Boolean(projectId);
  const save = (next: AssistantVoicePreferences, done: string) => act("save", async () => { setData(await saveAssistantVoice(spaceId, session, next, data.revision, projectId)); await onChange(); }, done);
  const set = <K extends keyof AssistantVoicePreferences>(key: K, value: AssistantVoicePreferences[K]) => setDraft({ ...draft, [key]: value });
  const voices = data.voiceCatalog ?? [];
  const classes = [...new Set(voices.map((voice) => voice.modelClass))];
  const picked = voices.find((voice) => voice.id === draft.voiceProfileId) ?? voices.find((voice) => voice.modelClass === draft.modelClass);
  const changed = JSON.stringify(draft) !== JSON.stringify(data.preferences);
  return (
    <div className="n-stack">
      <Rows>
        <Row title="Talk on calls" sub="Speaks and listens when someone calls"><Switch on={data.preferences.enabled} disabled={!may || busy !== null} label="Talk on calls" onChange={(on) => void save({ ...data.preferences, enabled: on }, on ? "Voice is on" : "Voice is off")} /></Row>
      </Rows>
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void save(draft, "Voice saved"); }}>
        <fieldset disabled={!may} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }} className="n-stack">
          <Field label="Voice"><Select value={draft.voiceProfileId ?? ""} onChange={(event) => { const voice = voices.find((item) => item.id === event.target.value); setDraft({ ...draft, voiceProfileId: voice?.id ?? null, ...(voice ? { modelClass: voice.modelClass } : {}) }); }}><option value="">Chosen for you</option>{voices.map((voice) => <option key={voice.id} value={voice.id}>{voice.name.replace(" · ", ", ")}</option>)}</Select></Field>
          <Field label="How it should talk"><TextArea maxLength={1000} rows={2} style={{ minHeight: 64 }} placeholder="Friendly and short. Say the price before the details." value={draft.deliveryInstructions} onChange={(event) => set("deliveryInstructions", event.target.value)} /></Field>
          <More title="Limits and language">
            <div className="n-grid">
              {!draft.voiceProfileId && classes.length > 1 && <Field label="Kind of voice"><Select value={draft.modelClass} onChange={(event) => set("modelClass", event.target.value as AssistantVoicePreferences["modelClass"])}>{classes.map((name) => <option key={name} value={name}>{name.charAt(0).toUpperCase() + name.slice(1)}</option>)}</Select></Field>}
              <Field label="Language" hint={`A code such as en or es. Use auto to follow the caller.${picked ? ` This voice knows ${picked.languages.join(", ")}.` : ""}`}><Input maxLength={24} value={draft.language} onChange={(event) => set("language", event.target.value)} /></Field>
              <Field label="Speed" hint="1 is normal"><Input type="number" min={0.5} max={2} step={0.1} value={draft.speed} onChange={(event) => set("speed", Number(event.target.value))} /></Field>
              <Field label="Pause before it answers"><Select value={draft.turnPause} onChange={(event) => set("turnPause", event.target.value as AssistantVoicePreferences["turnPause"])}><option value="fast">Short</option><option value="normal">Normal</option><option value="patient">Long</option></Select></Field>
              <Field label="Longest call, in minutes"><Input type="number" min={1} max={240} value={draft.maxCallMinutes} onChange={(event) => set("maxCallMinutes", Number(event.target.value))} /></Field>
              <Field label="Most a call may cost, in dollars"><Input type="number" min={0.01} max={100} step={0.01} value={draft.maxCallCostUsd} onChange={(event) => set("maxCallCostUsd", Number(event.target.value))} /></Field>
            </div>
            {!projectId && <Row title="Bots may set their own voice" sub="They stay within the limits above"><Switch on={draft.allowProjectOverrides} label="Bots may set their own voice" onChange={(on) => set("allowProjectOverrides", on)} /></Row>}
            {picked && <p className="n-small n-grey">List price of this voice: ${picked.speechRateUsdPerMillionCharacters} for a million characters spoken, plus about ${(30 * picked.transcriptionRateUsdPerSecond).toFixed(4)} a minute to listen. Phone line and thinking are extra. This is an estimate, not a bill.</p>}
          </More>
        </fieldset>
        {data.inherited && <p className="n-small n-grey">It uses the Space's voice now. Saving gives this bot its own.</p>}
        <Problem>{problem}</Problem>
        {changed && <Button tone="dark" type="submit" busy={busy !== null} disabled={!may} style={{ alignSelf: "flex-start" }}>Save</Button>}
        {!may && <p className="n-small n-grey">Only owners and admins can change this.</p>}
      </form>
      {!projectId && <More title="Typing with your voice"><Dictation spaceId={spaceId} session={session} canManage={canManage} /></More>}
    </div>
  );
}

const WINDOW = { hour: "Last hour", day: "Today", week: "Last 7 days" } as const;
function Dictation({ spaceId, session, canManage }: Where & { canManage: boolean }) {
  const { say } = useFeedback();
  const { data, error, reload } = useLoad(() => getSttSettings(spaceId, session), [spaceId, session]);
  const { busy, error: problem, act } = useAct();
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading rows={1} />;
  const choose = (model: string) => act("model", async () => { await setSttModel(spaceId, session, model === data.default_model ? null : model); await reload(); say(t("t.saved")); });
  return (
    <>
      <Field label="What turns your speech into text" hint={data.use_own_openrouter_key ? "Your own OpenRouter key pays for it." : "It counts towards your plan's limits."}>
        <Select value={data.effective_model} disabled={!canManage || busy !== null} onChange={(event) => void choose(event.target.value)}>{data.models.filter((model) => notCloudflare(model.id) || model.id === data.effective_model).map((model) => <option key={model.id} value={model.id}>{model.label}{model.isDefault ? " (usual)" : ""}</option>)}</Select>
      </Field>
      {data.fallback_reason && <p className="n-small n-grey">The one you picked can't be used now, so the usual one is.</p>}
      {data.usage && <p className="n-small n-grey">{data.usage.usage.map((row) => `${WINDOW[row.window]}: ${Math.round(row.used / 60)} of ${Math.round(row.limit / 60)} minutes`).join(". ")}.</p>}
      <Problem>{problem}</Problem>
    </>
  );
}
