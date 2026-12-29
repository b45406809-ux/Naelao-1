// What the server's short codes and access levels mean, in words.

import type { SharedMember, SharedPreset } from "@/lib/api/shared-projects";

export const ACCESS: ReadonlyArray<{ value: SharedPreset; label: string; means: string }> = [
  { value: "read_only", label: "Read only", means: "Reads the files and answers in the chat." },
  { value: "shared_files", label: "Add files", means: "Reads, and can add new files." },
  { value: "full", label: "Full access", means: "Reads, adds and changes files." },
];
export const accessName = (preset: SharedPreset | null | undefined): string => preset === "edit_named_target" ? "One file" : ACCESS.find((item) => item.value === preset)?.label ?? "No access yet";
export const accessMeans = (preset: SharedPreset | null | undefined): string => preset === "edit_named_target" ? "Changes one file only." : ACCESS.find((item) => item.value === preset)?.means ?? "";

/** An active bot can be asked for more than its owner agreed to. */
export const waitsForOwner = (member: Pick<SharedMember, "principal_type" | "status" | "requested_preset" | "accepted_preset">): boolean =>
  member.status === "pending" || (member.principal_type === "bot" && member.requested_preset !== member.accepted_preset);

export const PROJECT_ROLE: Record<SharedMember["role"], string> = { owner: "Owner", admin: "Admin", member: "Member", lead: "Lead bot", participant: "Bot" };

/** The owner first, then people, then the lead bot and the others; invited ones last in each half. */
export function sortMembers(members: readonly SharedMember[]): SharedMember[] {
  const rank = (member: SharedMember) => ["owner", "admin", "member", "lead", "participant"].indexOf(member.role) * 2 + (member.status === "pending" ? 1 : 0);
  return [...members].sort((a, b) => rank(a) - rank(b));
}

const STAYS: Record<string, string> = {
  no_accepted_host: "it has no main bot", several_hosts: "it has more than one main bot", stale_host_ownership: "its main bot has a new owner",
  owner_not_in_space: "its owner has left this Space", stale_guest_ownership: "an invited bot has a new owner",
  guest_without_accepted_access: "an invited bot was never given access", shared_funding_needs_review: "bots in it share one budget, which needs a check first",
};
export const staysReason = (reason: string | null): string => STAYS[reason ?? ""] ?? "it needs a check first";

const CODES: Record<string, string> = {
  stale_revision: "Someone changed this a moment ago. Look at it again, then retry.",
  not_pending: "This invite was already answered.",
  project_archived: "This project is put away. Restore it first.",
  already_member_or_invited: "They are already in this project, or already invited.",
  bot_not_found: "That bot is no longer here.",
  owner_cannot_leave: "The owner can't leave. Offer the project to someone else first.",
  no_ownership_offer: "That offer is no longer open.",
  lead_bot_of_yours_required: "This only works when the lead bot is yours.",
  bot_daily_limit_required: "Give the lead bot a daily limit first, in its settings.",
  not_archived: "Put the project away before you delete it.",
  too_many_tasks: "This list is full. A project holds 200 tasks.",
  invalid_title: "Give it a name of up to 160 characters.",
  coordination_member_facts_disabled: "Notes for everyone are switched off here. Turn them on under Note rules first.",
  coordination_member_facts_must_be_unpublished_first: "Take down the notes that everyone can see first. Nothing is ever hidden without you knowing.",
  coordination_policy_revision_conflict: "Someone else changed this rule a moment ago. Look again, then retry.",
  coordination_singleton_policy_revision_conflict: "Someone else changed this rule a moment ago. Look again, then retry.",
  coordination_singleton_active_duplicates: "There are already several notes of this kind. Take the extra ones down first.",
  coordination_singleton_reserved: "Only one note of this kind is allowed, and there is one already.",
  coordination_proposal_revision_conflict: "Someone else looked at this suggestion a moment ago. Look again, then retry.",
  coordination_proposal_limit_reached: "Too many suggestions are waiting. Ask an admin to look at them first.",
  coordination_request_limit_reached: "Too many questions are waiting. Ask an admin to answer them first.",
  project_manager_required: "Only the bot's owner can suggest a note for it.",
  decision_workspace_revision_stale: "The bot's files changed after it wrote this. You can say no, and it can ask again.",
  decision_workspace_revision_unavailable: "We couldn't check the bot's files, so this can't be approved now. Try again later.",
  active_decision_requires_explicit_supersession: "There is already a decision about this. Choose the one it replaces.",
  decision_revision_conflict: "This changed while you were looking. Look again, then retry.",
  project_decision_write_conflict: "This changed while you were looking. Look again, then retry.",
  lead_must_be_member: "The lead has to be someone in this Space.",
  forbidden: "Your role here doesn't allow that.",
  not_found: "That is no longer here, or it isn't open to you.",
  already_a_member: "They are already in this Space.",
  invitation_already_pending: "They already have an open invite. Cancel that one first to send another.",
  pending_invitation_limit: "There are 100 open invites already. Cancel some first.",
  owner_required_for_admin_invite: "Only the owner can invite an admin.",
  invitation_email_unavailable: "Invite emails can't be sent right now. Try again later.",
  invitation_authority_changed: "Your role changed a moment ago. Reload the page and try again.",
  invalid_invitation: "Check the email address.",
  invitation_not_pending: "That invite was already used or cancelled.",
  provisioning_intent_unavailable: "What you chose for this Space is no longer saved, so it can't be set up again. Contact support to get it back.",
  owner_or_admin_required: "Only an owner or admin of the Space can do that.",
};
export function codeText(cause: unknown): string | undefined {
  const code = typeof cause === "object" && cause && "errorCode" in cause ? String(cause.errorCode) : "";
  return CODES[code] ?? Object.entries(CODES).find(([known]) => known.includes("_") && known.length > 16 && code.includes(known))?.[1];
}

/** A text the template wrote in several languages: English, or the first there is. */
export const said = (text: Record<string, string> | undefined | null, fallback = ""): string => text?.en ?? Object.values(text ?? {})[0] ?? fallback;
export const plainName = (id: string): string => { const text = id.replace(/^.*[./]/, "").replace(/[_-]+/g, " ").trim(); return text.charAt(0).toUpperCase() + text.slice(1); };

/** The short key bots compare notes by: "Our website" becomes "our_website". */
export const noteKey = (label: string): string => label.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+|_+$/g, "").slice(0, 60).replace(/_+$/, "") || "note";
export const isNoteKey = (key: string): boolean => /^[a-z][a-z0-9_.:-]{0,95}$/.test(key);
