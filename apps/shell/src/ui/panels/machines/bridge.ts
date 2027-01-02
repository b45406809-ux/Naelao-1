// What an app open in the web preview may ask of Naelao. The app runs walled off, so everything it sends is checked here first.

import type { SpaceExtensionHostCapability } from "@/lib/api";
import type { BusinessActionDefinition } from "../work/app-actions";

type Rec = Record<string, unknown>;
const isRecord = (value: unknown): value is Rec => Boolean(value && typeof value === "object" && !Array.isArray(value));
const isId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(value);
const isPlace = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9._:-]{1,160}$/.test(value);
const isApp = (value: unknown): value is string => typeof value === "string" && /^[a-z][a-z0-9_-]{1,63}$/.test(value);
function bytes(value: unknown): number { try { return new TextEncoder().encode(JSON.stringify(value) ?? "").byteLength; } catch { return Infinity; } }
const LIMIT = 64_000;

export interface Review { appId: string; action: BusinessActionDefinition; input: Rec }
/** Ties a change an app asks for to an app and an action that are really installed, and fixes the exact values the person sees. */
export function prepareReview(appId: unknown, actionId: unknown, input: unknown, allowedApps: readonly string[], actions: readonly BusinessActionDefinition[]): Review {
  if (!isApp(appId) || !allowedApps.includes(appId)) throw new Error("business_action_app_not_allowed");
  if (typeof actionId !== "string" || !/^[a-z][a-zA-Z0-9]{0,63}$/.test(actionId)) throw new Error("business_action_id_invalid");
  const action = actions.find((item) => item.id === actionId);
  if (!action) throw new Error("business_action_not_available");
  if (!isRecord(input)) throw new Error("business_action_input_invalid");
  const size = bytes(input);
  if (size === Infinity) throw new Error("business_action_input_invalid");
  if (size > LIMIT) throw new Error("business_action_input_too_large");
  return { appId, action, input: JSON.parse(JSON.stringify(input)) as Rec };
}

export type ActionAsk = { id: string; appId: string; list: boolean; actionId?: string; input?: unknown };
export function readActionAsk(data: Rec, allowedApps: readonly string[]): ActionAsk | null {
  if (!isId(data.id) || !isApp(data.appId) || !allowedApps.includes(data.appId)) return null;
  if (data.operation === "list") return data.actionId === undefined && data.input === undefined ? { id: data.id, appId: data.appId, list: true } : null;
  if (data.operation !== "invoke" || typeof data.actionId !== "string" || !/^[a-z][a-zA-Z0-9]{0,63}$/.test(data.actionId) || !isRecord(data.input) || bytes(data.input) > LIMIT) return null;
  return { id: data.id, appId: data.appId, list: false, actionId: data.actionId, input: data.input };
}

/** The answer an app gets. A change that went through is never reported as failed because its answer was too long: the app might do it twice. */
export function actionAnswer(ok: boolean, value: unknown): { ok: true; result: unknown } | { ok: false; error: string } {
  if (!ok) return { ok: false, error: typeof value === "string" ? value.slice(0, 200) : "business_action_request_failed" };
  const size = bytes(value);
  if (size === Infinity) return { ok: false, error: "business_action_result_invalid" };
  if (size > LIMIT) return { ok: true, result: { status: "completed", result_omitted: true, error_code: "business_action_result_too_large" } };
  return { ok: true, result: value === undefined ? undefined : JSON.parse(JSON.stringify(value)) as unknown };
}

export interface TableGrant { gadgetId: string; tables: string[] }
export interface TableWriteGrant extends TableGrant { operations: string[] }
export interface TableSave { id: string; gadgetId: string; body: { operation: "insert" | "update" | "delete"; table: string; id?: string | number; record?: Rec } }
/** A row an app wants to keep in its own add-on's table. Only what the add-on declared gets through. */
export function readTableSave(data: Rec, grants: readonly TableWriteGrant[]): TableSave | null {
  const { id, gadgetId, table, operation, recordId, record } = data;
  if (!isId(id) || typeof gadgetId !== "string" || typeof table !== "string") return null;
  if (operation !== "insert" && operation !== "update" && operation !== "delete") return null;
  if (!grants.some((grant) => grant.gadgetId === gadgetId && grant.tables.includes(table) && grant.operations.includes(operation))) return null;
  const hasId = typeof recordId === "string" && recordId.length > 0 && recordId.length <= 256 || Number.isSafeInteger(recordId);
  if ((operation === "insert") ? recordId !== undefined : !hasId) return null;
  if (operation === "delete" ? record !== undefined : !isRecord(record) || bytes(record) > 30_000) return null;
  return { id, gadgetId, body: { operation, table, ...(hasId ? { id: recordId as string | number } : {}), ...(isRecord(record) ? { record } : {}) } };
}
export interface TableAsk { id: string; gadgetId: string; query: { operation: "list" | "get"; table: string; id?: string; limit?: number; newestFirst?: boolean } }
export function readTableAsk(data: Rec, grants: readonly TableGrant[]): TableAsk | null {
  const { id, gadgetId, table, operation, recordId, limit, newestFirst } = data;
  if (!isId(id) || typeof gadgetId !== "string" || typeof table !== "string" || !grants.some((grant) => grant.gadgetId === gadgetId && grant.tables.includes(table))) return null;
  if (operation !== "list" && operation !== "get") return null;
  if (operation === "get" ? typeof recordId !== "string" || recordId.length > 256 : recordId !== undefined) return null;
  if (limit !== undefined && (!Number.isSafeInteger(limit) || Number(limit) < 1 || Number(limit) > 200)) return null;
  if (newestFirst !== undefined && (operation !== "list" || typeof newestFirst !== "boolean")) return null;
  return { id, gadgetId, query: { operation, table, ...(typeof recordId === "string" ? { id: recordId } : {}), ...(typeof limit === "number" ? { limit } : {}), ...(newestFirst === true ? { newestFirst } : {}) } };
}

const SPACE_CALLS: readonly SpaceExtensionHostCapability[] = ["blueprint.dependencies", "blueprint.export", "blueprint.status", "marketplace.graduate", "blackboard.read", "blackboard.policy", "blackboard.sharing"];
export interface SpaceAsk { id: string; capability: SpaceExtensionHostCapability; input: unknown; /** Set when a person has to say yes first. */ confirm?: { kind: "wake"; botId: string; on: boolean } | { kind: "share"; botId: string; peers: string[]; dailyLimit: number } }
export function readSpaceAsk(data: Rec, capabilities: readonly string[]): SpaceAsk | null {
  const capability = SPACE_CALLS.find((item) => item === data.capability);
  if (!isId(data.id) || !capability || !capabilities.includes(capability)) return null;
  const input = data.input ?? {};
  if (bytes(input) > (capability === "blueprint.export" ? 4_500_000 : LIMIT)) return null;
  const ask = { id: data.id, capability, input };
  if (capability === "blackboard.policy") return isRecord(input) && isPlace(input.projectId) && typeof input.wakeEnabled === "boolean" ? { ...ask, confirm: { kind: "wake", botId: input.projectId, on: input.wakeEnabled } } : null;
  if (capability === "blackboard.sharing") {
    if (!isRecord(input) || !isPlace(input.projectId) || !Array.isArray(input.peers) || input.peers.length > 30 || !input.peers.every(isPlace)) return null;
    if (!Number.isSafeInteger(input.dailyLimit) || Number(input.dailyLimit) < 0 || Number(input.dailyLimit) > 50) return null;
    return { ...ask, confirm: { kind: "share", botId: input.projectId, peers: input.peers, dailyLimit: Number(input.dailyLimit) } };
  }
  return ask;
}

const PATHS = ["/api/data", "/api/storage", "/api/settings", "/api/assistant-voice", "/api/template-setup", "/api/phone-dashboard", "/api/phone-simulate", "/mcp"] as const;
const METHODS = ["GET", "POST", "DELETE", "PATCH"] as const;
export interface ServerAsk { id: string; method: (typeof METHODS)[number]; path: (typeof PATHS)[number]; query?: Record<string, string>; body?: unknown }
/** What each path needs: [to read it, to change it, the method that changes it]. */
const NEEDS: Partial<Record<ServerAsk["path"], { read?: string[]; PATCH?: string[]; POST?: string[] }>> = {
  "/api/settings": { read: ["extension.settings.read"], PATCH: ["extension.settings.read", "extension.settings.configure"] },
  "/api/assistant-voice": { read: ["assistant.voice.read"], PATCH: ["assistant.voice.configure"] },
  "/api/template-setup": { read: ["template.setup.read"], PATCH: ["template.setup.read", "template.setup.configure"] },
  "/api/phone-dashboard": { read: ["assistant.phone.read"] },
  "/api/phone-simulate": { POST: ["assistant.phone.simulate"] },
};
/** `ownSettings`: an app installed for one bot may reach its own settings and nothing else. */
export function readServerAsk(data: Rec, scope: { oneBot: boolean; ownSettings: boolean; capabilities: readonly string[] }): ServerAsk | null {
  const method = METHODS.find((item) => item === data.method), path = PATHS.find((item) => item === data.path);
  if (!isId(data.id) || !method || !path || (scope.oneBot && !(scope.ownSettings && path === "/api/settings"))) return null;
  if (path === "/mcp" && method !== "POST") return null;
  const needs = NEEDS[path];
  if (needs) {
    const wanted = method === "GET" ? needs.read : method === "DELETE" ? undefined : needs[method];
    if (!wanted?.every((item) => scope.capabilities.includes(item))) return null;
  }
  if (data.query !== undefined && !isRecord(data.query)) return null;
  const query = data.query;
  if (query && (Object.keys(query).length > 8 || Object.entries(query).some(([key, value]) => key.length > 64 || typeof value !== "string" || value.length > 256))) return null;
  if (path === "/api/template-setup" && (!query || Object.keys(query).length !== 2 || !isPlace(query.blueprint_id) || typeof query.project_id !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(query.project_id))) return null;
  if (data.body !== undefined && bytes(data.body) > LIMIT) return null;
  return { id: data.id, method, path, ...(query ? { query: query as Record<string, string> } : {}), ...(data.body !== undefined ? { body: data.body } : {}) };
}

/** Older apps send flat, small values only. */
export function readOldAction(data: Rec, botId: string): { action: string; payload: Rec } | null {
  if (data.type !== "mcp.ui_action" || data.projectId !== botId || typeof data.action !== "string" || !/^[a-z][a-z0-9_.:-]{0,127}$/i.test(data.action) || !isRecord(data.payload)) return null;
  const entries = Object.entries(data.payload);
  const fine = ([key, item]: [string, unknown]) => key.length <= 128 && (item === null || typeof item === "boolean" || (typeof item === "string" && item.length <= 16_384) || (typeof item === "number" && Number.isFinite(item)));
  return entries.length <= 128 && entries.every(fine) ? { action: data.action, payload: data.payload } : null;
}
export const asMessage = (data: unknown): Rec | null => isRecord(data) ? data : null;
