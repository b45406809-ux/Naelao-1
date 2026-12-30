import { isBlueprintSetupFieldVisible, type BlueprintSetupField } from "@naelao/agent-sdk";
import type { SpaceTemplateActivationPreview, SpaceTemplateFilesystemGrant, SpaceTemplateSetupValue, SpaceTemplateSetupValues } from "@/lib/api";

export type FieldGroups = Array<{ project_id: string; project_name: string; fields: BlueprintSetupField[] }>;
type Folders = Record<string, Record<string, string>>;

const fits = (field: BlueprintSetupField, value: SpaceTemplateSetupValue | undefined) => value !== undefined && typeof value === (field.type === "number" ? "number" : field.type === "boolean" ? "boolean" : "string");

/** The answers to start with: what was saved before where it still fits, else the template's own. */
export function startValues(groups: FieldGroups, saved: SpaceTemplateSetupValues = {}): SpaceTemplateSetupValues {
  const values: SpaceTemplateSetupValues = {};
  for (const group of groups) {
    const own: Record<string, SpaceTemplateSetupValue> = {};
    for (const field of group.fields) {
      if (!isBlueprintSetupFieldVisible(group.fields, field, own)) continue;
      const before = saved[group.project_id]?.[field.id], value = fits(field, before) ? before : field.defaultValue;
      if (value !== undefined) own[field.id] = value;
    }
    if (Object.keys(own).length) values[group.project_id] = own;
  }
  return values;
}

/** Sets or clears one answer, and drops answers to questions that no longer apply. */
export function setValue(values: SpaceTemplateSetupValues, group: FieldGroups[number], fieldId: string, value: SpaceTemplateSetupValue | undefined): SpaceTemplateSetupValues {
  const own = { ...values[group.project_id] };
  if (value === undefined || value === "") delete own[fieldId]; else own[fieldId] = value;
  for (const field of group.fields) if (!isBlueprintSetupFieldVisible(group.fields, field, own)) delete own[field.id];
  const next = { ...values };
  if (Object.keys(own).length) next[group.project_id] = own; else delete next[group.project_id];
  return next;
}

/** Visible questions that must be answered and are not. */
export function missing(groups: FieldGroups, values: SpaceTemplateSetupValues): BlueprintSetupField[] {
  return groups.flatMap((group) => group.fields.filter((field) => field.required && isBlueprintSetupFieldVisible(group.fields, field, values[group.project_id] ?? {}) && values[group.project_id]?.[field.id] === undefined));
}

/** Which folders each add-on may open. An add-on nobody touched is left out, so what it has now stays. */
export function folderGrants(dependencies: SpaceTemplateActivationPreview["dependencies"], picked: Folders): Record<string, SpaceTemplateFilesystemGrant[]> {
  const grants: Record<string, SpaceTemplateFilesystemGrant[]> = {};
  for (const [id, paths] of Object.entries(picked)) {
    const dependency = dependencies.find((item) => item.extension_id === id), usual = dependency?.status === "installed" ? "KEEP" : "NONE";
    if (!Object.values(paths).some((access) => access !== usual)) continue;
    grants[id] = (dependency?.summary?.shared_filesystem ?? []).flatMap(({ path }) => {
      const access = paths[path] ?? usual;
      if (access === "KEEP") { const now = dependency?.summary?.approved_shared_filesystem?.find((grant) => grant.path === path); return now ? [now] : []; }
      return access === "READ" || access === "READ_WRITE" ? [{ path, access }] : [];
    });
  }
  return grants;
}
