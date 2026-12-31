"use client";

import * as React from "react";
import { t } from "@/lib/i18n/screens/machines";
import type { BlueprintSetupField, ExtensionSettingsSchema } from "@naelao/agent-sdk";
import { callProjectExtensionSettings, callProjectExtensionSettingsAudit, type SessionCredentials } from "@/lib/api";
import { localizedExtensionFieldHelp, localizedExtensionFieldLabel, localizedExtensionOptionLabel } from "@/lib/extension-settings-locale";
import { Button, Failed, Field, Input, Loading, More, Note, Row, Rows, Select, Switch, plainError, useFeedback, useLoad } from "../../kit";
import { when } from "./machines";

type Value = string | number | boolean;
type Values = Record<string, Value>;
interface Snapshot {
  settings: Values; revision: number; can_configure?: boolean; migration_required?: boolean; activation_policy?: "owner_publish"; active_revision?: number; draft_revision?: number;
  draft?: { settings: Values | null; revision: number; base_active_revision: number; status: string; migration_required?: boolean } | null;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function SettingField({ field, value, disabled, onChange }: { field: BlueprintSetupField; value: Value | undefined; disabled: boolean; onChange: (value: Value | undefined) => void }) {
  const locale = typeof navigator === "undefined" ? "en" : navigator.language || "en";
  const label = localizedExtensionFieldLabel(field, locale), hint = localizedExtensionFieldHelp(field, locale);
  if (field.type === "boolean") return <Row title={label} sub={hint}><Switch label={label} on={typeof value === "boolean" ? value : field.defaultValue ?? false} disabled={disabled} onChange={onChange} /></Row>;
  if (field.type === "select") return (
    <Field label={label} hint={hint}><Select required={field.required} disabled={disabled} value={typeof value === "string" ? value : field.defaultValue ?? ""} onChange={(event) => onChange(event.target.value || undefined)}>
      {!field.required && <option value="">{t("machines.chooseLater")}</option>}{field.options.map((option) => <option key={option.value} value={option.value}>{localizedExtensionOptionLabel(field, option.value, locale, option.label)}</option>)}
    </Select></Field>);
  if (field.type === "number") return <Field label={label} hint={hint}><Input type="number" required={field.required} min={field.minimum} max={field.maximum} step={field.integer ? 1 : "any"} disabled={disabled} value={typeof value === "number" ? value : field.defaultValue ?? ""} onChange={(event) => onChange(event.target.value === "" ? undefined : Number(event.target.value))} /></Field>;
  return <Field label={label} hint={hint}><Input required={field.required} minLength={field.minLength} maxLength={field.maxLength} disabled={disabled} value={typeof value === "string" ? value : field.defaultValue ?? ""} onChange={(event) => onChange(event.target.value === "" && !field.required ? undefined : event.target.value)} /></Field>;
}

/** Settings of an app installed for one bot. Some apps keep changes as a draft until an owner turns them on. */
export function AppSettings({ spaceId, botId, installId, schema, mayChange, session }: { spaceId: string; botId: string; installId: string; schema: ExtensionSettingsSchema; mayChange: boolean; session: SessionCredentials }) {
  const { say, confirm } = useFeedback();
  const [values, setValues] = React.useState<Values>({});
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState("");
  const call = async (body?: unknown) => await callProjectExtensionSettings(spaceId, botId, installId, session, body === undefined ? { method: "GET" } : { method: "PATCH", body }) as Snapshot;
  const { data, error, reload } = useLoad(async () => {
    const next = await call();
    const draft = next.activation_policy === "owner_publish" && next.draft?.status === "draft" ? next.draft : null;
    setValues(draft?.settings ?? next.settings ?? {});
    return { next, draft };
  }, [spaceId, botId, installId, session]);
  if (!data) return error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Loading rows={2} />;
  const { next, draft } = data;
  const drafts = next.activation_policy === "owner_publish", may = mayChange && next.can_configure !== false;
  const revision = next.active_revision ?? next.revision, draftRevision = next.draft_revision ?? next.draft?.revision ?? 0;
  const stale = Boolean(draft && draft.base_active_revision !== revision), review = next.migration_required || draft?.migration_required;
  const act = async (body: unknown, done: string) => {
    setBusy(true); setProblem("");
    try { await call(body); await reload(); say(done); } catch (cause) { setProblem(plainError(cause)); throw cause; } finally { setBusy(false); }
  };
  const save = (event: React.FormEvent) => {
    event.preventDefault();
    void act(drafts ? { action: "save_draft", settings: values, draft_revision: draftRevision, base_active_revision: revision } : { settings: values, revision }, drafts ? t("machines.draftSaved") : t("machines.saved")).catch(() => undefined);
  };
  const shown = schema.fields.filter((field) => { const rule = "visibleWhen" in field ? field.visibleWhen : undefined; return !rule || values[rule.fieldId] === rule.equals; });
  const changed = draft ? schema.fields.filter((field) => !same(next.settings[field.id] ?? field.defaultValue, values[field.id] ?? field.defaultValue)).map((field) => localizedExtensionFieldLabel(field, "en")) : [];
  return (
    <form className="n-stack" onSubmit={save}>
      {review && <Note tone="warn">{t("machines.appChanged")}</Note>}
      {stale && <Note tone="warn">{t("machines.draftStale")}</Note>}
      {draft && <Note>{t("machines.draft")} {changed.length > 0 && t("machines.draftChanged", { list: changed.join(", ") })}</Note>}
      {shown.map((field) => <SettingField key={field.id} field={field} value={values[field.id]} disabled={!may || busy} onChange={(value) => setValues((now) => { const after = { ...now }; if (value === undefined) delete after[field.id]; else after[field.id] = value; return after; })} />)}
      {problem && <Note tone="bad">{problem}</Note>}
      {may ? <span className="n-line">
        <Button type="submit" tone="dark" busy={busy}>{drafts ? t("machines.saveDraft") : t("machines.save")}</Button>
        {draft && <Button tone="line" disabled={busy || review || stale || !same(values, draft.settings ?? {})} onClick={() => confirm({ title: t("machines.useSettingsTitle"), text: t("machines.useSettingsText"), yes: t("machines.useThem"), run: () => act({ action: "publish", draft_revision: draftRevision, expected_active_revision: revision, confirm: true }, t("machines.settingsInUse")) })}>{t("machines.useDraft")}</Button>}
      </span> : <span className="n-small n-grey">{t("machines.onlyManagers")}</span>}
      <More title={t("machines.whoChanged")}><History load={() => callProjectExtensionSettingsAudit(spaceId, botId, installId, session)} fields={schema.fields} /></More>
    </form>
  );
}

function History({ load, fields }: { load: () => ReturnType<typeof callProjectExtensionSettingsAudit>; fields: readonly BlueprintSetupField[] }) {
  const { data, error, reload } = useLoad(load, []);
  if (!data) return error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Loading rows={2} />;
  const label = (id: string) => { const field = fields.find((item) => item.id === id); return field ? localizedExtensionFieldLabel(field, "en") : id; };
  return data.events.length === 0 ? <span className="n-grey">{t("machines.noChanges")}</span>
    : <Rows>{data.events.map((event) => <Row key={event.event_id} title={event.changed_field_ids.map(label).join(", ") || t("machines.savedNoChanges")} sub={`${event.actor_agent_id ? t("machines.actorBot") : event.actor_role === "owner" ? t("machines.actorOwner") : t("machines.actorAdmin")}, ${when(event.created_at)}`} />)}</Rows>;
}
