"use client";

import * as React from "react";
import type { BlueprintSetupField } from "@naelao/agent-sdk";
import type { SharedFilesystemGrant } from "@/lib/api";
import { localizedExtensionFieldHelp, localizedExtensionFieldLabel, localizedExtensionOptionLabel } from "@/lib/extension-settings-locale";
import { Field, Input, Row, Rows, Select, Switch } from "../../kit";
import { t } from "@/lib/i18n/screens/content";

export type Answer = string | number | boolean;
const language = () => typeof navigator === "undefined" ? "en" : navigator.language || "en";
export const questionLabel = (field: BlueprintSetupField) => localizedExtensionFieldLabel(field, language());

/** One question an add-on or a template asks, in the person's own language where the maker wrote it. */
export function Question({ field, value, disabled, onChange }: { field: BlueprintSetupField; value: Answer | undefined; disabled?: boolean; onChange: (value: Answer | undefined) => void }) {
  const label = questionLabel(field), hint = localizedExtensionFieldHelp(field, language());
  if (field.type === "boolean") return <Row title={label} sub={hint}><Switch label={label} on={typeof value === "boolean" ? value : field.defaultValue ?? false} disabled={disabled} onChange={onChange} /></Row>;
  const shared = { disabled, required: field.required };
  return <Field label={label} hint={hint}>{field.type === "select"
    ? <Select {...shared} value={typeof value === "string" ? value : field.defaultValue ?? ""} onChange={(event) => onChange(event.target.value || undefined)}>
        {!field.required && <option value="">{t("content.question.later")}</option>}
        {field.options.map((option) => <option key={option.value} value={option.value}>{localizedExtensionOptionLabel(field, option.value, language(), option.label)}</option>)}
      </Select>
    : field.type === "number"
      ? <Input {...shared} type="number" min={field.minimum} max={field.maximum} step={field.integer ? 1 : "any"} value={typeof value === "number" ? value : field.defaultValue ?? ""} onChange={(event) => onChange(event.target.value === "" ? undefined : Number(event.target.value))} />
      : <Input {...shared} minLength={field.minLength} maxLength={field.maxLength} value={typeof value === "string" ? value : field.defaultValue ?? ""} onChange={(event) => onChange(event.target.value === "" && !field.required ? undefined : event.target.value)} />}</Field>;
}

/** Which shared folders something may use. Never more than it asked for. */
export function FolderPicker({ asked, chosen, disabled, onChange }: { asked: readonly SharedFilesystemGrant[]; chosen: readonly SharedFilesystemGrant[]; disabled?: boolean; onChange: (next: SharedFilesystemGrant[]) => void }) {
  return <Rows label={t("content.folders.label")}>{asked.map(({ path, access }) => (
    <Row key={path} title={path} sub={access === "READ" ? t("content.folders.wantsRead") : t("content.folders.wantsBoth")}>
      <Select aria-label={t("content.folders.access", { path })} style={{ width: "auto" }} disabled={disabled} value={chosen.find((grant) => grant.path === path)?.access ?? ""} onChange={(event) => {
        const next = event.target.value as SharedFilesystemGrant["access"] | "";
        onChange([...chosen.filter((grant) => grant.path !== path), ...next ? [{ path, access: next }] : []]);
      }}><option value="">{t("content.folders.none")}</option><option value="READ">{t("content.folders.read")}</option>{access === "READ_WRITE" && <option value="READ_WRITE">{t("content.folders.readChange")}</option>}</Select>
    </Row>))}</Rows>;
}
