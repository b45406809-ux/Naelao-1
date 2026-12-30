// What an add-on lets an owner do by hand: read its list strictly, and build only the values it asked for.

import type { BusinessActionObjectSchema } from "@naelao/agent-sdk";
import { ApiError } from "@/lib/api";

export interface BusinessActionDefinition {
  id: string;
  name: string;
  description: string;
  permission: string;
  roles: Array<"owner" | "admin">;
  effects: "transactional_write" | "read_only";
  idempotency: "required" | "none";
  approval: "none";
  inputSchema: BusinessActionObjectSchema;
  outputSchema: BusinessActionObjectSchema;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function isScalarActionProperty(value: unknown): boolean {
  if (!isRecord(value) || !Object.keys(value).every(name => ["type", "description", "minimum", "maximum", "minLength", "maxLength", "pattern"].includes(name))
    || !["string", "integer", "boolean"].includes(String(value.type))) return false;
  if (value.description !== undefined && (typeof value.description !== "string" || value.description.length > 512)) return false;
  if (value.pattern !== undefined && (typeof value.pattern !== "string" || value.pattern.length > 256)) return false;
  for (const bound of ["minimum", "maximum"] as const) if (value[bound] !== undefined && !Number.isSafeInteger(value[bound])) return false;
  for (const bound of ["minLength", "maxLength"] as const) if (value[bound] !== undefined
    && (!Number.isSafeInteger(value[bound]) || Number(value[bound]) < 0)) return false;
  if (value.minimum !== undefined && value.maximum !== undefined && Number(value.minimum) > Number(value.maximum)) return false;
  if (value.minLength !== undefined && value.maxLength !== undefined && Number(value.minLength) > Number(value.maxLength)) return false;
  if (value.type !== "integer" && (value.minimum !== undefined || value.maximum !== undefined)
    || value.type !== "string" && (value.minLength !== undefined || value.maxLength !== undefined)) return false;
  return true;
}

function isActionSchema(value: unknown, allowArray = true): value is BusinessActionObjectSchema {
  if (!isRecord(value) || value.type !== "object" || value.additionalProperties !== false
    || !Array.isArray(value.required) || value.required.length > 16 || !isRecord(value.properties)
    || Object.keys(value.properties).length < 1 || Object.keys(value.properties).length > 16) return false;
  const propertyNames = new Set(Object.keys(value.properties));
  if (new Set(value.required).size !== value.required.length
    || value.required.some((field: unknown) => typeof field !== "string" || !propertyNames.has(field))) return false;
  return Object.entries(value.properties).every(([key, field]) => {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key)) return false;
    if (isScalarActionProperty(field)) return true;
    return allowArray && isRecord(field) && field.type === "array"
      && Object.keys(field).every(name => ["type", "items", "minItems", "maxItems"].includes(name))
      && Number.isSafeInteger(field.maxItems) && Number(field.maxItems) > 0 && Number(field.maxItems) <= 100
      && (field.minItems === undefined || Number.isSafeInteger(field.minItems) && Number(field.minItems) >= 0
        && Number(field.minItems) <= Number(field.maxItems))
      && isActionSchema(field.items, false);
  });
}

export function parseBusinessActionList(value: unknown): BusinessActionDefinition[] {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.actions) || value.actions.length > 32)
    throw new Error("business_action_response_invalid");
  const actions = value.actions.map((candidate): BusinessActionDefinition => {
    if (!isRecord(candidate) || typeof candidate.id !== "string" || !/^[a-z][a-zA-Z0-9]{0,63}$/.test(candidate.id)
      || typeof candidate.name !== "string" || !candidate.name.trim() || candidate.name.length > 128
      || typeof candidate.description !== "string" || candidate.description.length > 512
      || typeof candidate.permission !== "string" || candidate.permission.length > 128
      || !Array.isArray(candidate.roles) || !candidate.roles.length || candidate.roles.length > 2
      || new Set(candidate.roles).size !== candidate.roles.length
      || candidate.roles.some(role => role !== "owner" && role !== "admin")
      || !["transactional_write", "read_only"].includes(String(candidate.effects))
      || !["required", "none"].includes(String(candidate.idempotency)) || candidate.approval !== "none"
      || candidate.effects === "read_only" && candidate.idempotency !== "none"
      || candidate.effects === "transactional_write" && candidate.idempotency !== "required"
      || !isActionSchema(candidate.inputSchema, false) || !isActionSchema(candidate.outputSchema)) {
      throw new Error("business_action_response_invalid");
    }
    return candidate as unknown as BusinessActionDefinition;
  });
  if (new Set(actions.map(action => action.id)).size !== actions.length) throw new Error("business_action_response_invalid");
  return actions;
}

export function buildBusinessActionPayload(schema: BusinessActionObjectSchema, values: Record<string, string | boolean>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(schema.properties)) {
    const value = values[key];
    if (field.type === "array") throw new Error(`${key}_unsupported_input_schema`);
    if (field.type === "boolean") {
      if (value !== undefined) result[key] = value === true;
      continue;
    }
    if (typeof value !== "string" || value === "") continue;
    if (field.type === "integer") {
      const numeric = Number(value);
      if (!Number.isSafeInteger(numeric) || field.minimum !== undefined && numeric < field.minimum
        || field.maximum !== undefined && numeric > field.maximum) throw new Error(`${key}_invalid`);
      result[key] = numeric;
      continue;
    }
    if (field.minLength !== undefined && value.length < field.minLength || field.maxLength !== undefined && value.length > field.maxLength)
      throw new Error(`${key}_invalid`);
    result[key] = value;
  }
  if (schema.required.some(key => result[key] === undefined)) throw new Error("business_action_required_fields_missing");
  return result;
}

export function isUncertainBusinessActionFailure(error: unknown): boolean {
  return error instanceof ApiError ? error.status === 0 || error.status >= 500 : true;
}

export function initialValues(schema: BusinessActionObjectSchema): Record<string, string | boolean> {
  return Object.fromEntries(Object.entries(schema.properties).map(([key, field]) => [key,
    /^idempotency_?key$/i.test(key) ? "" : field.type === "boolean" ? false : ""]));
}

export const isKeyField = (name: string) => /^idempotency_?key$/i.test(name);
/** The same key makes a repeat safe; a changed form is a new request. */
export const withFreshKeys = (schema: BusinessActionObjectSchema, values: Record<string, string | boolean>): Record<string, string | boolean> =>
  ({ ...values, ...Object.fromEntries(Object.keys(schema.properties).filter(isKeyField).map((name) => [name, crypto.randomUUID()])) });
