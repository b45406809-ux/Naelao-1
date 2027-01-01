// A client's own control over who sees their bots, and the partner application (spec Part 33, 33.15).
import { apiFetch } from "./core";
import type { SessionCredentials } from "./core";

export interface PartnerLink { id: string; partner: string; linked_at: number; cap_credits?: number | null }

const path = (spaceId: string, rest: string) => `/v1/spaces/${encodeURIComponent(spaceId)}/${rest}`;

export interface PartnerAccount { name: string; status: "applied" | "approved" | "rejected" | "suspended" | "left" }
export interface PartnerApplication { name: string; country: string; field: string; offering: string; experience: string }
export const getPartnerAccount = (spaceId: string, session: SessionCredentials) =>
  apiFetch<{ account: PartnerAccount | null }>(path(spaceId, "partner-account"), { session }).then((body) => body.account);
export const applyAsPartner = (spaceId: string, session: SessionCredentials, application: PartnerApplication) =>
  apiFetch<unknown>(path(spaceId, "partner-account"), { session, method: "POST", body: JSON.stringify(application) });
export const listPartnerLinks = (spaceId: string, session: SessionCredentials) =>
  apiFetch<{ partners: PartnerLink[] }>(path(spaceId, "partner-links"), { session }).then((body) => body.partners);
export const previewPartnerLink = (spaceId: string, session: SessionCredentials, code: string) =>
  apiFetch<{ partner: string }>(path(spaceId, "partner-links"), { session, method: "POST", body: JSON.stringify({ code }) });
export const acceptPartnerLink = (spaceId: string, session: SessionCredentials, code: string) =>
  apiFetch<unknown>(path(spaceId, "partner-links"), { session, method: "POST", body: JSON.stringify({ code, confirm: true }) });
export const endPartnerLink = (spaceId: string, session: SessionCredentials, id: string) =>
  apiFetch<unknown>(path(spaceId, `partner-links/${encodeURIComponent(id)}`), { session, method: "DELETE" });
