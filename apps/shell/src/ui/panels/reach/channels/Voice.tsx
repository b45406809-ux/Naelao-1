"use client";

import { t as st } from "@/lib/i18n/screens/bots";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import type { AssistantVoicePreferences } from "@naelao/agent-sdk";
import { getAssistantVoice, getSttSettings, saveAssistantVoice, setSttModel } from "@/lib/api";
import { Button, Failed, Field, Input, Loading, More, Row, Rows, Select, Switch, TextArea, useFeedback, useLoad } from "../../../kit";
import { Problem, useAct, type Where } from "../common";
import { t as panel } from "@/lib/i18n/screens/panels-a";
import { VOICE_PRIVACY_ON } from "@/lib/voice-privacy";
import { useShell } from "../../../shell/ShellData";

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
        <Row title={st("bots.talkCalls")} sub={st("bots.talkCalls.b")}><Switch on={data.preferences.enabled} disabled={!may || busy !== null} label={st("bots.talkCalls")} onChange={(on) => void save({ ...data.preferences, enabled: on }, on ? st("bots.voiceOn") : st("bots.voiceOff"))} /></Row>
        <VoicePrivacyRow />
      </Rows>
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void save(draft, st("bots.voiceSaved")); }}>
        <fieldset disabled={!may} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }} className="n-stack">
          <Field label={st("bots.voice")}><Select value={draft.voiceProfileId ?? ""} onChange={(event) => { const voice = voices.find((item) => item.id === event.target.value); setDraft({ ...draft, voiceProfileId: voice?.id ?? null, ...(voice ? { modelClass: voice.modelClass } : {}) }); }}><option value="">{st("bots.chosenForYou")}</option>{voices.map((voice) => <option key={voice.id} value={voice.id}>{voice.name.replace(" · ", ", ")}</option>)}</Select></Field>
          <Field label={st("bots.howTalk")}><TextArea maxLength={1000} rows={2} style={{ minHeight: 64 }} placeholder={st("bots.howTalk.ph")} value={draft.deliveryInstructions} onChange={(event) => set("deliveryInstructions", event.target.value)} /></Field>
          <More title={st("bots.limitsLang")}>
            <div className="n-grid">
              {!draft.voiceProfileId && classes.length > 1 && <Field label={st("bots.kindVoice")}><Select value={draft.modelClass} onChange={(event) => set("modelClass", event.target.value as AssistantVoicePreferences["modelClass"])}>{classes.map((name) => <option key={name} value={name}>{name.charAt(0).toUpperCase() + name.slice(1)}</option>)}</Select></Field>}
              <Field label={st("bots.language")} hint={`${st("bots.langHint")}${picked ? ` ${st("bots.langKnows", { languages: picked.languages.join(", ") })}` : ""}`}><Input maxLength={24} value={draft.language} onChange={(event) => set("language", event.target.value)} /></Field>
              <Field label={st("bots.speed")} hint={st("bots.speed.h")}><Input type="number" min={0.5} max={2} step={0.1} value={draft.speed} onChange={(event) => set("speed", Number(event.target.value))} /></Field>
              <Field label={st("bots.pauseBefore")}><Select value={draft.turnPause} onChange={(event) => set("turnPause", event.target.value as AssistantVoicePreferences["turnPause"])}><option value="fast">{st("bots.short")}</option><option value="normal">{st("bots.normal")}</option><option value="patient">{st("bots.long")}</option></Select></Field>
              <Field label={st("bots.longestCall")}><Input type="number" min={1} max={240} value={draft.maxCallMinutes} onChange={(event) => set("maxCallMinutes", Number(event.target.value))} /></Field>
              <Field label={st("bots.mostCost")}><Input type="number" min={0.01} max={100} step={0.01} value={draft.maxCallCostUsd} onChange={(event) => set("maxCallCostUsd", Number(event.target.value))} /></Field>
            </div>
            {!projectId && <Row title={st("bots.ownVoice")} sub={st("bots.ownVoice.b")}><Switch on={draft.allowProjectOverrides} label={st("bots.ownVoice")} onChange={(on) => set("allowProjectOverrides", on)} /></Row>}
            {picked && <p className="n-small n-grey">{st("bots.listPrice", { speech: picked.speechRateUsdPerMillionCharacters, listen: (30 * picked.transcriptionRateUsdPerSecond).toFixed(4) })}</p>}
          </More>
        </fieldset>
        {data.inherited && <p className="n-small n-grey">{st("bots.spaceVoice")}</p>}
        <Problem>{problem}</Problem>
        {changed && <Button tone="dark" type="submit" busy={busy !== null} disabled={!may} style={{ alignSelf: "flex-start" }}>{st("bots.save")}</Button>}
        {!may && <p className="n-small n-grey">{st("bots.onlyOwners")}</p>}
      </form>
      {!projectId && <More title={st("bots.typingVoice")}><Dictation spaceId={spaceId} session={session} canManage={canManage} /></More>}
    </div>
  );
}

/** The link to what voice companies keep. Nothing outside staging. */
export function VoicePrivacyRow() {
  const { href } = useShell();
  if (!VOICE_PRIVACY_ON()) return null;
  return <Row title={st("bots.voicePrivacy")}><a className="n-btn line small" href={href("voice-privacy")} target="_blank" rel="noreferrer">{panel("panelsA.open")}</a></Row>;
}

const WINDOW = { get hour() { return st("bots.w.hour"); }, get day() { return st("bots.today"); }, get week() { return st("bots.w.week"); } };
function Dictation({ spaceId, session, canManage }: Where & { canManage: boolean }) {
  const { say } = useFeedback();
  const { data, error, reload } = useLoad(() => getSttSettings(spaceId, session), [spaceId, session]);
  const { busy, error: problem, act } = useAct();
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading rows={1} />;
  const choose = (model: string) => act("model", async () => { await setSttModel(spaceId, session, model === data.default_model ? null : model); await reload(); say(t("t.saved")); });
  return (
    <>
      <Field label={st("bots.stt.label")} hint={data.use_own_openrouter_key ? st("bots.stt.own") : st("bots.stt.plan")}>
        <Select value={data.effective_model} disabled={!canManage || busy !== null} onChange={(event) => void choose(event.target.value)}>{data.models.filter((model) => notCloudflare(model.id) || model.id === data.effective_model).map((model) => <option key={model.id} value={model.id}>{model.isDefault ? st("bots.usualSuffix", { name: model.label }) : model.label}</option>)}</Select>
      </Field>
      {data.fallback_reason && <p className="n-small n-grey">{st("bots.stt.fallback")}</p>}
      {data.usage && <p className="n-small n-grey">{data.usage.usage.map((row) => st("bots.stt.usage", { window: WINDOW[row.window], used: Math.round(row.used / 60), limit: Math.round(row.limit / 60) })).join(". ")}.</p>}
      <Problem>{problem}</Problem>
    </>
  );
}
