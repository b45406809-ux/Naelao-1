/** Public forms: an extension declares fields, Naelao draws the page and saves each answer as one row of the
 * extension's own table. The extension supplies words only, never HTML, script or style. */

export const EXTENSION_FORM_FIELD_TYPES = ["text", "long_text", "email", "phone", "number", "yes_no", "choice"] as const;
export type ExtensionFormFieldType = (typeof EXTENSION_FORM_FIELD_TYPES)[number];
export interface ExtensionFormField { name: string; label: string; type: ExtensionFormFieldType; required?: boolean; options?: readonly string[] }
export interface ExtensionForm { id: string; title: string; intro?: string; table: string; fields: readonly ExtensionFormField[] }

export const EXTENSION_FORM_MAX_PER_GADGET = 3;
export const EXTENSION_FORM_MAX_FIELDS = 12;
const COLUMN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const FORM_ID = /^[a-z][a-z0-9_-]{0,62}$/;
// A public page must never collect what signs someone in or moves their money.
const SECRET = /pass(word|code|phrase)|\bpin\b|\botp\b|one[- ]time code|card ?number|\bcvv\b|\bcvc\b|security code|social security|\bssn\b|seed phrase|private key|api[- _]?key|bank account|\biban\b|routing number/i;

const line = (value: unknown, max: number): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);
const only = (value: unknown, keys: string[]) => Boolean(value) && typeof value === "object" && !Array.isArray(value) && Object.keys(value as object).every(key => keys.includes(key));

/** Returns the error code for a gadget's `forms`, or null when they are acceptable. */
export function extensionFormsProblem(forms: unknown): string | null {
  if (!Array.isArray(forms) || !forms.length || forms.length > EXTENSION_FORM_MAX_PER_GADGET) return "invalid_extension_forms";
  const ids = new Set<string>();
  for (const form of forms as ExtensionForm[]) {
    if (!only(form, ["id", "title", "intro", "table", "fields"]) || typeof form.id !== "string" || !FORM_ID.test(form.id) || ids.has(form.id)
      || !line(form.title, 80) || (form.intro !== undefined && !line(form.intro, 300)) || typeof form.table !== "string" || !COLUMN.test(form.table)
      || !Array.isArray(form.fields) || !form.fields.length || form.fields.length > EXTENSION_FORM_MAX_FIELDS) return "invalid_extension_forms";
    ids.add(form.id);
    const names = new Set<string>();
    for (const field of form.fields) {
      if (!only(field, ["name", "label", "type", "required", "options"]) || typeof field.name !== "string" || !COLUMN.test(field.name)
        || /^(id|outside_content)$/i.test(field.name) || names.has(field.name.toLowerCase()) || !line(field.label, 80)
        || !EXTENSION_FORM_FIELD_TYPES.includes(field.type) || (field.required !== undefined && typeof field.required !== "boolean")) return "invalid_extension_form_field";
      names.add(field.name.toLowerCase());
      if ((field.type === "choice") !== (field.options !== undefined)) return "invalid_extension_form_field";
      if (field.options !== undefined && (!Array.isArray(field.options) || !field.options.length || field.options.length > 20
        || new Set(field.options).size !== field.options.length || !(field.options as readonly unknown[]).every(option => line(option, 80)))) return "invalid_extension_form_field";
    }
    if ([form.title, form.intro ?? "", ...form.fields.flatMap(field => [field.name.replaceAll("_", " "), field.label, ...(field.options ?? [])])].some(text => SECRET.test(text)))
      return "extension_form_asks_for_secret";
  }
  return null;
}

/** Turns what a visitor sent into the row to save. Only declared fields are read; anything else is ignored. */
export function extensionFormRecord(form: ExtensionForm, sent: (name: string) => string | null): { record: Record<string, string | number | boolean> } | { field: string } {
  const record: Record<string, string | number | boolean> = {};
  for (const field of form.fields) {
    const raw = (sent(field.name) ?? "").replace(/\r\n/g, "\n").trim();
    if (field.type === "yes_no") {
      if (field.required && !raw) return { field: field.name };
      record[field.name] = Boolean(raw);
      continue;
    }
    if (!raw) {
      if (field.required) return { field: field.name };
      continue;
    }
    if (raw.length > (field.type === "long_text" ? 2000 : 200)) return { field: field.name };
    if (field.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) return { field: field.name };
    if (field.type === "phone" && !/^\+?[0-9 ().-]{5,30}$/.test(raw)) return { field: field.name };
    if (field.type === "choice" && !field.options!.includes(raw)) return { field: field.name };
    if (field.type === "number") {
      const number = Number(raw);
      if (!Number.isFinite(number)) return { field: field.name };
      record[field.name] = number;
      continue;
    }
    record[field.name] = raw;
  }
  return { record };
}
