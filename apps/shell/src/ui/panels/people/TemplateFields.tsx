"use client";

import { t } from "@/lib/i18n/screens/people";
import * as React from "react";
import { isBlueprintSetupFieldVisible, resolveBlueprintSetupFieldHelpText, resolveBlueprintSetupFieldLabel, resolveBlueprintSetupOptionLabel } from "@naelao/agent-sdk";
import type { SpaceTemplateSetupValues } from "@/lib/api";
import { Field, Input, Select } from "../../kit";
import { setValue, type FieldGroups } from "./template-logic";

/** The questions a template asks, by bot. */
export function TemplateFields({ groups, values, onChange }: { groups: FieldGroups; values: SpaceTemplateSetupValues; onChange: (values: SpaceTemplateSetupValues, group: string, field: string) => void }) {
  const [locale, setLocale] = React.useState("en");
  React.useEffect(() => setLocale(navigator.language || "en"), []);
  return <>{groups.map((group) => {
    const own = values[group.project_id] ?? {};
    return (
      <div key={group.project_id} className="n-stack">
        {groups.length > 1 ? <strong>{group.project_name}</strong> : null}
        {group.fields.filter((field) => isBlueprintSetupFieldVisible(group.fields, field, own)).map((field) => {
          const value = own[field.id], set = (next: string | number | boolean | undefined) => onChange(setValue(values, group, field.id, next), group.project_id, field.id);
          return (
            <Field key={field.id} label={field.required ? resolveBlueprintSetupFieldLabel(field, locale) : t("people.ifYouLikeSuffix", { label: resolveBlueprintSetupFieldLabel(field, locale) })} hint={resolveBlueprintSetupFieldHelpText(field, locale)}>
              {field.type === "boolean" ? <Select required={Boolean(field.required)} value={typeof value === "boolean" ? String(value) : ""} onChange={(event) => set(event.target.value === "" ? undefined : event.target.value === "true")}><option value="">{t("people.choose")}</option><option value="true">{t("people.yes")}</option><option value="false">{t("people.no")}</option></Select>
                : field.type === "select" ? <Select required={Boolean(field.required)} value={typeof value === "string" ? value : ""} onChange={(event) => set(event.target.value || undefined)}><option value="">{t("people.choose")}</option>{field.options.map((option) => <option key={option.value} value={option.value}>{resolveBlueprintSetupOptionLabel(field, option.value, locale)}</option>)}</Select>
                  : field.type === "number" ? <Input type="number" required={Boolean(field.required)} min={field.minimum} max={field.maximum} step={field.integer ? 1 : "any"} value={typeof value === "number" ? value : ""} onChange={(event) => set(event.target.value === "" || Number.isNaN(event.target.valueAsNumber) ? undefined : event.target.valueAsNumber)} />
                    : <Input required={Boolean(field.required)} minLength={field.minLength} maxLength={field.maxLength} value={typeof value === "string" ? value : ""} onChange={(event) => set(event.target.value)} />}
            </Field>);
        })}
      </div>);
  })}</>;
}
