// A partner's view of their clients, and a client's own control over who sees their bots (spec Part 33, 33.4a).
import { apiFetch } from "./core";
import type { SessionCredentials } from "./core";

export interface PartnerClient {
  id: string; label: string; state: "invited" | "working" | "needs_attention" | "stopped";
  last_good_run?: number | null; problems?: Array<{ kind: "run_failed" | "run_missed" | "schedule_stopped" | "limit_near" | "limit_reached"; at: number }>;
  credits_this_month?: number; cap_credits?: number | null;
}
export interface PartnerLink { id: string; partner: string; linked_at: number; cap_credits?: number | null }

const path = (spaceId: string, rest: string) => `/spaces/${encodeURIComponent(spaceId)}/${rest}`;

export interface PartnerAccount { name: string; status: "applied" | "approved" | "rejected" | "suspended" | "left" }
export interface PartnerApplication { name: string; country: string; field: string; offering: string; experience: string }
export const getPartnerAccount = (spaceId: string, session: SessionCredentials) =>
  apiFetch<{ account: PartnerAccount | null }>(path(spaceId, "partner-account"), { session }).then((body) => body.account);
export const applyAsPartner = (spaceId: string, session: SessionCredentials, application: PartnerApplication) =>
  apiFetch<unknown>(path(spaceId, "partner-account"), { session, method: "POST", body: JSON.stringify(application) });
export const listPartnerClients = (spaceId: string, session: SessionCredentials) =>
  apiFetch<{ clients: PartnerClient[] }>(path(spaceId, "partner-clients"), { session }).then((body) => body.clients);
export const invitePartnerClient = (spaceId: string, session: SessionCredentials, label: string) =>
  apiFetch<{ id: string; code: string }>(path(spaceId, "partner-clients"), { session, method: "POST", body: JSON.stringify({ label }) });
export const removePartnerClient = (spaceId: string, session: SessionCredentials, id: string) =>
  apiFetch<unknown>(path(spaceId, `partner-clients/${encodeURIComponent(id)}`), { session, method: "DELETE" });
export const setPartnerClientLimit = (spaceId: string, session: SessionCredentials, id: string, credits: number | null) =>
  apiFetch<unknown>(path(spaceId, `partner-clients/${encodeURIComponent(id)}/limit`), { session, method: "PUT", body: JSON.stringify({ credits }) });
export const listPartnerLinks = (spaceId: string, session: SessionCredentials) =>
  apiFetch<{ partners: PartnerLink[] }>(path(spaceId, "partner-links"), { session }).then((body) => body.partners);
export const previewPartnerLink = (spaceId: string, session: SessionCredentials, code: string) =>
  apiFetch<{ partner: string }>(path(spaceId, "partner-links"), { session, method: "POST", body: JSON.stringify({ code }) });
export const acceptPartnerLink = (spaceId: string, session: SessionCredentials, code: string) =>
  apiFetch<unknown>(path(spaceId, "partner-links"), { session, method: "POST", body: JSON.stringify({ code, confirm: true }) });
export const endPartnerLink = (spaceId: string, session: SessionCredentials, id: string) =>
  apiFetch<unknown>(path(spaceId, `partner-links/${encodeURIComponent(id)}`), { session, method: "DELETE" });
