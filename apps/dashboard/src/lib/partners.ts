// Part 33: the team's review of partner applications and releases.
import { ApiRequestError, apiFetch } from "./api";

export type PartnerStatus = "applied" | "approved" | "rejected" | "suspended" | "left";
export interface Partner {
  space_id: string; name: string; country: string; field: string; offering: string; experience: string;
  status: PartnerStatus; applied_at: string;
}
export interface Release { id: string; publisher_space_id: string; extension_id: string; version: string; created_at: string }
/** A release that was offered at some point, so copies may be running. */
export interface LiveRelease extends Release { status: "listed" | "revoked"; paused_at: string | null }
export interface PauseResult { notified: number; notice_failed: number }

const REGULATED = new Set(["law", "finance", "health"]);

/** The reviews that may follow each state, as the server allows them. */
export function partnerActions(partner: Pick<Partner, "status" | "field">): Array<{ status: "approved" | "rejected" | "suspended"; label: string }> {
  const approve = REGULATED.has(partner.field) ? [] : [{ status: "approved" as const, label: partner.status === "suspended" ? "Restore" : "Approve" }];
  if (partner.status === "applied") return [...approve, { status: "rejected", label: "Reject" }];
  if (partner.status === "approved") return [{ status: "suspended", label: "Suspend" }];
  return partner.status === "suspended" ? approve : [];
}

export const isForbidden = (error: unknown) => error instanceof ApiRequestError && error.status === 403;
/** The server answers 404 while the partner program is switched off. */
export const isSwitchedOff = (error: unknown) => error instanceof ApiRequestError && error.status === 404;

export async function listPartners(): Promise<Partner[]> {
  return (await apiFetch<{ partners: Partner[] }>("/v1/platform/partners")).partners;
}
export async function reviewPartner(spaceId: string, status: string): Promise<void> {
  await apiFetch(`/v1/platform/partners/${encodeURIComponent(spaceId)}`, { method: "PATCH", body: JSON.stringify({ status }) });
}
export async function listReleases(): Promise<{ releases: Release[]; live: LiveRelease[] }> {
  return apiFetch<{ releases: Release[]; live: LiveRelease[] }>("/v1/platform/partner-releases");
}
export async function reviewRelease(id: string, status: "listed" | "rejected"): Promise<void> {
  await apiFetch(`/v1/platform/partner-releases/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ status }) });
}
export async function pauseRelease(id: string, paused: boolean): Promise<PauseResult> {
  return apiFetch<PauseResult>(`/v1/platform/partner-releases/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ paused }) });
}
