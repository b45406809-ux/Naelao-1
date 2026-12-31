// What the server's short codes and access levels mean, in words.

import { t } from "@/lib/i18n/screens/people";
import type { SharedMember, SharedPreset } from "@/lib/api/shared-projects";

const access = (value: SharedPreset, label: "people.access.readOnly" | "people.access.addFiles" | "people.access.full", means: "people.access.readOnlyMeans" | "people.access.addFilesMeans" | "people.access.fullMeans") =>
  ({ value, get label() { return t(label); }, get means() { return t(means); } });
export const ACCESS: ReadonlyArray<{ value: SharedPreset; label: string; means: string }> = [
  access("read_only", "people.access.readOnly", "people.access.readOnlyMeans"),
  access("shared_files", "people.access.addFiles", "people.access.addFilesMeans"),
  access("full", "people.access.full", "people.access.fullMeans"),
];
export const accessName = (preset: SharedPreset | null | undefined): string => preset === "edit_named_target" ? t("people.access.oneFile") : ACCESS.find((item) => item.value === preset)?.label ?? t("people.access.none");
export const accessMeans = (preset: SharedPreset | null | undefined): string => preset === "edit_named_target" ? t("people.access.oneFileMeans") : ACCESS.find((item) => item.value === preset)?.means ?? "";

/** An active bot can be asked for more than its owner agreed to. */
export const waitsForOwner = (member: Pick<SharedMember, "principal_type" | "status" | "requested_preset" | "accepted_preset">): boolean =>
  member.status === "pending" || (member.principal_type === "bot" && member.requested_preset !== member.accepted_preset);

export const PROJECT_ROLE: Record<SharedMember["role"], string> = {
  get owner() { return t("people.role.owner"); }, get admin() { return t("people.role.admin"); }, get member() { return t("people.role.member"); },
  get lead() { return t("people.role.lead"); }, get participant() { return t("people.role.bot"); },
};

/** The owner first, then people, then the lead bot and the others; invited ones last in each half. */
export function sortMembers(members: readonly SharedMember[]): SharedMember[] {
  const rank = (member: SharedMember) => ["owner", "admin", "member", "lead", "participant"].indexOf(member.role) * 2 + (member.status === "pending" ? 1 : 0);
  return [...members].sort((a, b) => rank(a) - rank(b));
}

const STAYS = {
  no_accepted_host: "people.stays.noHost", several_hosts: "people.stays.severalHosts", stale_host_ownership: "people.stays.hostOwner",
  owner_not_in_space: "people.stays.ownerLeft", stale_guest_ownership: "people.stays.guestOwner",
  guest_without_accepted_access: "people.stays.guestAccess", shared_funding_needs_review: "people.stays.funding",
} as const;
export const staysReason = (reason: string | null): string => t(STAYS[reason as keyof typeof STAYS] ?? "people.stays.other");

const CODES = {
  stale_revision: "people.code.stale_revision",
  not_pending: "people.code.not_pending",
  project_archived: "people.code.project_archived",
  already_member_or_invited: "people.code.already_member_or_invited",
  bot_not_found: "people.code.bot_not_found",
  owner_cannot_leave: "people.code.owner_cannot_leave",
  no_ownership_offer: "people.code.no_ownership_offer",
  lead_bot_of_yours_required: "people.code.lead_bot_of_yours_required",
  bot_daily_limit_required: "people.code.bot_daily_limit_required",
  not_archived: "people.code.not_archived",
  too_many_tasks: "people.code.too_many_tasks",
  invalid_title: "people.code.invalid_title",
  coordination_member_facts_disabled: "people.code.coordination_member_facts_disabled",
  coordination_member_facts_must_be_unpublished_first: "people.code.coordination_member_facts_must_be_unpublished_first",
  coordination_policy_revision_conflict: "people.code.ruleRevision",
  coordination_singleton_policy_revision_conflict: "people.code.ruleRevision",
  coordination_singleton_active_duplicates: "people.code.coordination_singleton_active_duplicates",
  coordination_singleton_reserved: "people.code.coordination_singleton_reserved",
  coordination_proposal_revision_conflict: "people.code.coordination_proposal_revision_conflict",
  coordination_proposal_limit_reached: "people.code.coordination_proposal_limit_reached",
  coordination_request_limit_reached: "people.code.coordination_request_limit_reached",
  project_manager_required: "people.code.project_manager_required",
  decision_workspace_revision_stale: "people.code.decision_workspace_revision_stale",
  decision_workspace_revision_unavailable: "people.code.decision_workspace_revision_unavailable",
  active_decision_requires_explicit_supersession: "people.code.active_decision_requires_explicit_supersession",
  decision_revision_conflict: "people.code.changedWhileLooking",
  project_decision_write_conflict: "people.code.changedWhileLooking",
  lead_must_be_member: "people.code.lead_must_be_member",
  forbidden: "people.code.forbidden",
  not_found: "people.code.not_found",
  already_a_member: "people.code.already_a_member",
  invitation_already_pending: "people.code.invitation_already_pending",
  pending_invitation_limit: "people.code.pending_invitation_limit",
  owner_required_for_admin_invite: "people.code.owner_required_for_admin_invite",
  invitation_email_unavailable: "people.code.invitation_email_unavailable",
  invitation_authority_changed: "people.code.invitation_authority_changed",
  invalid_invitation: "people.code.invalid_invitation",
  invitation_not_pending: "people.code.invitation_not_pending",
  provisioning_intent_unavailable: "people.code.provisioning_intent_unavailable",
  owner_or_admin_required: "people.code.owner_or_admin_required",
} as const;
export function codeText(cause: unknown): string | undefined {
  const code = typeof cause === "object" && cause && "errorCode" in cause ? String(cause.errorCode) : "";
  const key = CODES[code as keyof typeof CODES] ?? Object.entries(CODES).find(([known]) => known.includes("_") && known.length > 16 && code.includes(known))?.[1];
  return key ? t(key) : undefined;
}

/** A text the template wrote in several languages: English, or the first there is. */
export const said = (text: Record<string, string> | undefined | null, fallback = ""): string => text?.en ?? Object.values(text ?? {})[0] ?? fallback;
export const plainName = (id: string): string => { const text = id.replace(/^.*[./]/, "").replace(/[_-]+/g, " ").trim(); return text.charAt(0).toUpperCase() + text.slice(1); };

/** The short key bots compare notes by: "Our website" becomes "our_website". */
export const noteKey = (label: string): string => label.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+|_+$/g, "").slice(0, 60).replace(/_+$/, "") || "note";
export const isNoteKey = (key: string): boolean => /^[a-z][a-z0-9_.:-]{0,95}$/.test(key);
