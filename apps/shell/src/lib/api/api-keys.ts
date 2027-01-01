// 11.G7: keys that let the owner's own programs talk to a bot. The secret is returned only on create and rotate.
import { apiFetch, type SessionCredentials } from "./core";

export type ApiKeyScope = "bots:read" | "messages:send" | "messages:read" | "usage:read";
export interface ApiKey {
  id: string;
  name: string;
  key_prefix: string;
  scopes: ApiKeyScope[];
  status: "active" | "revoked";
  bot_id: string | null;
  daily_request_limit: number;
  per_minute_limit: number;
  created_at: string;
  used_today: number;
}
export interface NewApiKey { id: string; plaintext: string }
export interface ApiKeyUsage { days: Array<{ usage_date: string; request_count: number; credits: number }> }

const base = (spaceId: string) => `/v1/spaces/${encodeURIComponent(spaceId)}/api-keys`;
const one = (spaceId: string, keyId: string) => `${base(spaceId)}/${encodeURIComponent(keyId)}`;

export async function listApiKeys(spaceId: string, session: SessionCredentials): Promise<ApiKey[]> {
  return (await apiFetch<{ keys: ApiKey[] }>(base(spaceId), { session, cache: "no-store" })).keys;
}
export function createApiKey(spaceId: string, session: SessionCredentials, input: { name: string; scopes: ApiKeyScope[]; bot_id: string | null; per_minute_limit: number; daily_request_limit: number }): Promise<NewApiKey> {
  return apiFetch<NewApiKey>(base(spaceId), { method: "POST", body: JSON.stringify(input), session, retries: 0 });
}
export function rotateApiKey(spaceId: string, keyId: string, session: SessionCredentials): Promise<NewApiKey> {
  return apiFetch<NewApiKey>(`${one(spaceId, keyId)}/rotate`, { method: "POST", session, retries: 0 });
}
export function revokeApiKey(spaceId: string, keyId: string, session: SessionCredentials): Promise<{ revoked: boolean }> {
  return apiFetch(one(spaceId, keyId), { method: "DELETE", session });
}
export function getApiKeyUsage(spaceId: string, keyId: string, session: SessionCredentials): Promise<ApiKeyUsage> {
  return apiFetch<ApiKeyUsage>(`${one(spaceId, keyId)}/usage`, { session, cache: "no-store" });
}
