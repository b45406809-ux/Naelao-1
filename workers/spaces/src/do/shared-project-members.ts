import { execute, queryAll, queryOne } from "@naelao/db";
import { runApps } from "./shared-project-apps.js";

// Part 24 (P24.04, P24.05): one grant per shared Project and principal. Every change bumps the revision, and
// history stays: an ended grant keeps its row and a new invitation adds another.

type Sql = Parameters<typeof queryOne>[0];
const PRESETS = ["read_only", "shared_files", "edit_named_target", "full"] as const;
type Preset = typeof PRESETS[number];

export interface SharedMembership {
  id: string; space_id: string; project_id: string; principal_type: "human" | "bot"; principal_id: string;
  role: "owner" | "admin" | "member" | "participant" | "lead"; status: "pending" | "active" | "declined" | "revoked";
  requested_preset: Preset | null; requested_target: string | null; accepted_preset: Preset | null; accepted_target: string | null;
  accepting_owner_id: string | null; inviter_id: string; revision: number; created_at: string; updated_at: string;
  owner_offered_at?: string | null;
}

export interface SharedResult { status: number; body: Record<string, unknown> }
const fail = (status: number, error_code: string): SharedResult => ({ status, body: { error_code } });
const notFound = () => fail(404, "not_found");

const isPreset = (value: unknown): value is Preset => PRESETS.includes(value as Preset);
const rank = (preset: Preset) => PRESETS.indexOf(preset);
/** A named-target preset needs a safe relative file path; no other preset carries one. */
function validTarget(preset: Preset, target: unknown): boolean {
  if (preset !== "edit_named_target") return target === undefined || target === null;
  return typeof target === "string" && target.length > 0 && target.length <= 200
    && target.split("/").every((part) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(part));
}

function project(sql: Sql, spaceId: string, projectId: string) {
  return queryOne<{ created_by: string; status: string }>(sql,
    "SELECT created_by, status FROM projects WHERE id = ? AND space_id = ? AND entity_type = 'shared_project'", projectId, spaceId);
}
const botOwner = (sql: Sql, spaceId: string, botId: string) => queryOne<{ created_by: string | null }>(sql,
  "SELECT created_by FROM projects WHERE id = ? AND space_id = ? AND entity_type = 'bot' AND status = 'active'", botId, spaceId)?.created_by ?? null;
const live = (sql: Sql, projectId: string, type: string, principalId: string) => queryOne<SharedMembership>(sql,
  "SELECT * FROM shared_project_memberships WHERE project_id = ? AND principal_type = ? AND principal_id = ? AND status IN ('pending','active')",
  projectId, type, principalId);
const humanRole = (sql: Sql, projectId: string, userId: string) => {
  const row = live(sql, projectId, "human", userId);
  return row?.status === "active" ? row.role : null;
};
const manages = (role: string | null) => role === "owner" || role === "admin";

export function addOwnerMembership(sql: Sql, spaceId: string, projectId: string, ownerId: string, now: string): void {
  execute(sql, `INSERT INTO shared_project_memberships(id,space_id,project_id,principal_type,principal_id,role,status,accepting_owner_id,inviter_id,revision,created_at,updated_at)
    VALUES(?,?,?,'human',?,'owner','active',?,?,1,?,?)`, crypto.randomUUID(), spaceId, projectId, ownerId, ownerId, ownerId, now, now);
}

/** Members see everyone and their grants. Someone only invited, or a bot owner deciding, sees that invitation alone. */
export function listMembers(sql: Sql, spaceId: string, projectId: string, actorId: string): SharedResult {
  if (!project(sql, spaceId, projectId)) return notFound();
  const all = queryAll<SharedMembership>(sql,
    "SELECT * FROM shared_project_memberships WHERE project_id = ? AND status IN ('pending','active') ORDER BY created_at, id", projectId);
  if (humanRole(sql, projectId, actorId)) return { status: 200, body: { data: all, funding_bot_id: fundingBot(sql, spaceId, projectId)?.bot_id ?? null } };
  const own = all.filter((row) => row.principal_type === "human" ? row.principal_id === actorId : botOwner(sql, spaceId, row.principal_id) === actorId);
  return own.length ? { status: 200, body: { data: own } } : notFound();
}

export function invite(sql: Sql, spaceId: string, projectId: string, actorId: string, input: {
  principal_type?: unknown; principal_id?: unknown; role?: unknown; preset?: unknown; target?: unknown;
}): SharedResult {
  const found = project(sql, spaceId, projectId);
  const actor = found ? humanRole(sql, projectId, actorId) : null;
  if (!found || !actor) return notFound();
  if (!manages(actor)) return fail(403, "forbidden");
  if (found.status !== "active") return fail(409, "project_archived");
  const type = input.principal_type, principalId = input.principal_id;
  if ((type !== "human" && type !== "bot") || typeof principalId !== "string" || !principalId || principalId.length > 128) return fail(400, "invalid_invitation");
  let role: SharedMembership["role"] = "participant", preset: Preset | null = null, target: string | null = null;
  if (type === "human") {
    if (input.role !== undefined && input.role !== "admin" && input.role !== "member") return fail(400, "invalid_invitation");
    role = input.role === "admin" ? "admin" : "member";
  } else {
    preset = input.preset === undefined ? "read_only" : isPreset(input.preset) ? input.preset : null;
    if (!preset || !validTarget(preset, input.target)) return fail(400, "invalid_invitation");
    target = preset === "edit_named_target" ? input.target as string : null;
    if (!botOwner(sql, spaceId, principalId)) return fail(404, "bot_not_found");
  }
  if (live(sql, projectId, type, principalId)) return fail(409, "already_member_or_invited");
  const id = crypto.randomUUID(), now = new Date().toISOString();
  execute(sql, `INSERT INTO shared_project_memberships(id,space_id,project_id,principal_type,principal_id,role,status,requested_preset,requested_target,inviter_id,revision,created_at,updated_at)
    VALUES(?,?,?,?,?,?,'pending',?,?,?,1,?,?)`, id, spaceId, projectId, type, principalId, role, preset, target, actorId, now, now);
  return { status: 201, body: { id, revision: 1, status: "pending" } };
}

export function decide(sql: Sql, spaceId: string, projectId: string, membershipId: string, actorId: string, action: "accept" | "decline" | "remove", input: {
  revision?: unknown; accepted_preset?: unknown; accepted_target?: unknown;
}): SharedResult {
  if (!project(sql, spaceId, projectId)) return notFound();
  const row = queryOne<SharedMembership>(sql, "SELECT * FROM shared_project_memberships WHERE id = ? AND project_id = ?", membershipId, projectId);
  if (!row || (row.status !== "pending" && row.status !== "active")) return notFound();
  // A bot is answered for by whoever owns it now, not by whoever owned it when invited.
  const own = row.principal_type === "human" ? row.principal_id === actorId : botOwner(sql, spaceId, row.principal_id) === actorId;
  const manager = manages(humanRole(sql, projectId, actorId));
  if (action === "remove" ? !own && !manager : !own) return own || manager || humanRole(sql, projectId, actorId) ? fail(403, "forbidden") : notFound();
  if (input.revision !== row.revision) return fail(409, "stale_revision");
  if (row.role === "owner") return fail(409, "owner_cannot_leave");
  const now = new Date().toISOString(), revision = row.revision + 1;
  if (action === "accept") {
    if (project(sql, spaceId, projectId)!.status !== "active") return fail(409, "project_archived");
    // An active bot can also accept: that is how its owner agrees to a wider grant asked later.
    const widerAsked = row.status === "active" && row.principal_type === "bot" && (row.requested_preset !== row.accepted_preset || row.requested_target !== row.accepted_target);
    if (row.status !== "pending" && !widerAsked) return fail(409, "not_pending");
    let preset: Preset | null = null, target: string | null = null;
    if (row.principal_type === "bot") {
      const asked = row.requested_preset!;
      const chosen = input.accepted_preset === undefined ? asked : isPreset(input.accepted_preset) ? input.accepted_preset : null;
      if (!chosen) return fail(400, "invalid_preset");
      // The owner may narrow what was asked, never widen it.
      preset = rank(chosen) > rank(asked) ? asked : chosen;
      if (preset === "edit_named_target") {
        target = asked === "edit_named_target" ? row.requested_target : typeof input.accepted_target === "string" ? input.accepted_target : null;
        if (!validTarget(preset, target)) return fail(400, "invalid_target");
      }
    }
    execute(sql, "UPDATE shared_project_memberships SET status='active', accepted_preset=?, accepted_target=?, accepting_owner_id=?, revision=?, updated_at=? WHERE id=?",
      preset, target, actorId, revision, now, row.id);
    return { status: 200, body: { id: row.id, revision, status: "active", accepted_preset: preset } };
  }
  if (action === "decline" && row.status !== "pending") return fail(409, "not_pending");
  const status = action === "decline" ? "declined" : "revoked";
  execute(sql, "UPDATE shared_project_memberships SET status=?, revision=?, updated_at=? WHERE id=?", status, revision, now, row.id);
  return { status: 200, body: { id: row.id, revision, status } };
}

/** The lead is one accepted bot, or none. It coordinates; it gains no access beyond its own grant. */
export function setLead(sql: Sql, spaceId: string, projectId: string, actorId: string, botId: unknown): SharedResult {
  if (!project(sql, spaceId, projectId)) return notFound();
  const actor = humanRole(sql, projectId, actorId);
  if (!actor) return notFound();
  if (!manages(actor)) return fail(403, "forbidden");
  if (botId !== null && (typeof botId !== "string" || live(sql, projectId, "bot", botId)?.status !== "active")) return fail(404, "bot_not_a_member");
  const now = new Date().toISOString();
  execute(sql, "UPDATE shared_project_memberships SET role='participant', revision=revision+1, updated_at=? WHERE project_id=? AND role='lead' AND status='active'", now, projectId);
  if (botId !== null) execute(sql, "UPDATE shared_project_memberships SET role='lead', revision=revision+1, updated_at=? WHERE project_id=? AND principal_type='bot' AND principal_id=? AND status='active'", now, projectId, botId);
  return { status: 200, body: { lead_bot_id: botId } };
}

/** 200 only for a current human member: an invitation alone opens nothing. */
export function memberOnly(sql: Sql, spaceId: string, projectId: string, actorId: string): SharedResult {
  const role = project(sql, spaceId, projectId) ? humanRole(sql, projectId, actorId) : null;
  if (!role || role !== "owner" && queryOne(sql, "SELECT 1 AS gone FROM projects WHERE id = ? AND status = 'archived'", projectId)) return notFound();
  const threads = queryAll<{ id: string }>(sql, "SELECT id FROM threads WHERE project_id = ? AND space_id = ? ORDER BY updated_at DESC LIMIT 20", projectId, spaceId);
  return { status: 200, body: { thread_ids: threads.map((thread) => thread.id) } };
}

/** The bot whose daily spending limit covers other people's bots here, while everything it was switched on with still holds. */
export function fundingBot(sql: Sql, spaceId: string, projectId: string): { bot_id: string; owner_id: string } | null {
  return queryOne<{ bot_id: string; owner_id: string }>(sql,
    `SELECT f.bot_id, f.enabled_by AS owner_id FROM shared_project_funding f
       JOIN projects b ON b.id = f.bot_id AND b.space_id = f.space_id AND b.entity_type = 'bot' AND b.status = 'active'
         AND b.created_by = f.enabled_by AND b.daily_spend_cap_credits > 0
       JOIN shared_project_memberships m ON m.project_id = f.project_id AND m.principal_type = 'bot' AND m.principal_id = f.bot_id AND m.status = 'active'
      WHERE f.project_id = ? AND f.space_id = ?`, projectId, spaceId) ?? null;
}

/** P24.12: optional shared funding, off unless switched on. The sender still pays; only the daily limit a run counts
 *  against changes. Only a manager of the Project who owns the lead bot may put that bot's limit behind it. */
export function setFunding(sql: Sql, spaceId: string, projectId: string, actorId: string, enabled: unknown): SharedResult {
  if (!project(sql, spaceId, projectId)) return notFound();
  const actor = humanRole(sql, projectId, actorId);
  if (!actor) return notFound();
  if (!manages(actor) || typeof enabled !== "boolean") return fail(403, "forbidden");
  if (!enabled) {
    execute(sql, "DELETE FROM shared_project_funding WHERE project_id = ?", projectId);
    return { status: 200, body: { funding_bot_id: null } };
  }
  const lead = queryOne<{ id: string; created_by: string | null; cap: number | null }>(sql,
    `SELECT b.id, b.created_by, b.daily_spend_cap_credits AS cap FROM shared_project_memberships m
       JOIN projects b ON b.id = m.principal_id AND b.space_id = m.space_id AND b.status = 'active'
      WHERE m.project_id = ? AND m.principal_type = 'bot' AND m.role = 'lead' AND m.status = 'active'`, projectId);
  if (!lead || lead.created_by !== actorId) return fail(409, "lead_bot_of_yours_required");
  if (!((lead.cap ?? 0) > 0)) return fail(409, "bot_daily_limit_required");
  execute(sql, "INSERT OR REPLACE INTO shared_project_funding(project_id,space_id,bot_id,enabled_by,created_at) VALUES(?,?,?,?,?)",
    projectId, spaceId, lead.id, actorId, new Date().toISOString());
  return { status: 200, body: { funding_bot_id: lead.id } };
}

export type SharedAction = { kind: "read" } | { kind: "add_shared_file" } | { kind: "write_file"; path: string } | { kind: "other_effect" };

/** Whether an accepted preset covers an action. Anything not named here is refused. */
export function presetAllows(preset: Preset, target: string | null, action: SharedAction): boolean {
  if (action.kind === "read" || preset === "full") return true;
  if (preset === "shared_files") return action.kind === "add_shared_file";
  if (preset === "edit_named_target") return action.kind === "write_file" && target !== null && action.path === target;
  return false;
}

/** P24.06: the one answer to "may this Bot act in this Project for this person now". Read again before every
 *  effect: it reflects current membership, ownership and revisions, and refuses when any of them is missing. */
/** One bot answers a message: the one @mentioned, else the lead, else the first that joined. */
export function pickResponder(sql: Sql, projectId: string, text: string): string | null {
  const bots = queryAll<{ id: string; name: string; role: string }>(sql,
    `SELECT b.id, b.name, m.role FROM shared_project_memberships m JOIN projects b ON b.id = m.principal_id AND b.status = 'active'
     WHERE m.project_id = ? AND m.principal_type = 'bot' AND m.status = 'active' ORDER BY m.created_at, b.id`, projectId);
  const said = text.normalize("NFC").toLowerCase();
  // Longest name first, so "@Ann Marie" is not taken for "@Ann".
  const mentioned = [...bots].sort((a, b) => b.name.length - a.name.length).find((bot) => {
    const handle = bot.name.normalize("NFC").toLowerCase();
    return [handle, handle.replace(/\s+/g, "")].some((name) => said.split(`@${name}`).slice(1).some((after) => !/^[\p{L}\p{N}_]/u.test(after)));
  });
  return (mentioned ?? bots.find((bot) => bot.role === "lead") ?? bots[0])?.id ?? null;
}

export function resolveRunAuthority(sql: Sql, spaceId: string, projectId: string, actorId: string, requestedBotId: unknown, threadId: unknown, text?: unknown): SharedResult {
  const found = project(sql, spaceId, projectId);
  const actor = found ? live(sql, projectId, "human", actorId) : null;
  if (!found || found.status !== "active" || !actor || actor.status !== "active") return notFound();
  const botId = requestedBotId ?? pickResponder(sql, projectId, typeof text === "string" ? text : "");
  if (typeof botId !== "string") return fail(409, "no_bot_in_project");
  const grant = live(sql, projectId, "bot", botId);
  const bot = queryOne<{ created_by: string | null; default_agent_id: string | null; bot_paused: number; name: string; description: string | null }>(sql,
    "SELECT created_by, default_agent_id, bot_paused, name, description FROM projects WHERE id = ? AND space_id = ? AND entity_type = 'bot' AND status = 'active'", botId, spaceId);
  if (!grant || grant.status !== "active" || !grant.accepted_preset || !bot?.default_agent_id || !bot.created_by) return notFound();
  // A bot that changed hands waits for its new owner to accept again.
  if (bot.created_by !== grant.accepting_owner_id) return fail(403, "reacceptance_required");
  if (bot.bot_paused) return fail(423, "bot_paused");
  const thread = typeof threadId === "string" ? queryOne<{ session_id: string | null }>(sql,
    "SELECT session_id FROM threads WHERE id = ? AND project_id = ? AND space_id = ? AND status = 'active'", threadId, projectId, spaceId) : null;
  if (!thread) return notFound();
  const funding = fundingBot(sql, spaceId, projectId);
  return { status: 200, body: {
    // The funder's own bots already count against the funder's limits.
    ...(funding && funding.owner_id !== bot.created_by ? { funding_bot_id: funding.bot_id } : {}),
    space_id: spaceId, project_id: projectId, entity_type: "shared_project", thread_id: threadId,
    session_id: thread.session_id,
    performer: { kind: "bot", acting_bot_id: botId, agent_id: bot.default_agent_id, bot_owner_id: bot.created_by,
      name: bot.name, instructions: bot.description ?? "" },
    authority_id: actor.id, authority_revision: actor.revision, membership: { id: grant.id, revision: grant.revision },
    preset: grant.accepted_preset, target: grant.accepted_target,
    // Only a full-access bot may act in the Project's connected accounts.
    ...(grant.accepted_preset === "full" ? { apps: runApps(sql, projectId) } : {}),
  } };
}

/** P24.10: may this bot's installed extension act in this shared chat? The installation is the bot's own, the
 *  permission is the Project membership, and both are read again before every effect. */
export function extensionAuthority(sql: Sql, spaceId: string, threadId: string, tenantId: string, installationId: string) {
  return queryOne<{ project_id: string; bot_id: string; bot_owner_id: string; session_id: string; preset: string; target: string | null;
    extension_id: string; generation: number; manifest_json: string }>(sql,
    `SELECT p.id AS project_id, b.id AS bot_id, b.created_by AS bot_owner_id, t.session_id, m.accepted_preset AS preset, m.accepted_target AS target,
        i.extension_id, i.generation, man.manifest_json
       FROM threads t
       JOIN projects p ON p.id = t.project_id AND p.space_id = t.space_id AND p.entity_type = 'shared_project' AND p.status = 'active'
       JOIN extension_instances i ON i.instance_id = ? AND i.tenant_id = ? AND i.space_id = t.space_id AND i.scope = 'PROJECT_BOUND'
         AND i.status = 'active' AND i.release_version IS NOT NULL
       JOIN extension_installation_manifests man ON man.instance_id = i.instance_id AND man.tenant_id = i.tenant_id
         AND man.space_id = i.space_id AND man.pinned_artifact_sha256 IS NOT NULL
       JOIN projects b ON b.id = i.project_id AND b.space_id = t.space_id AND b.entity_type = 'bot' AND b.status = 'active' AND b.bot_paused = 0
       JOIN shared_project_memberships m ON m.project_id = p.id AND m.principal_type = 'bot' AND m.principal_id = b.id
         AND m.status = 'active' AND m.accepted_preset IS NOT NULL AND m.accepting_owner_id = b.created_by
       JOIN shared_project_memberships h ON h.project_id = p.id AND h.principal_type = 'human' AND h.principal_id = b.created_by AND h.status = 'active'
      WHERE t.id = ? AND t.space_id = ? AND t.status = 'active' AND t.session_id IS NOT NULL`,
    installationId, tenantId, threadId, spaceId);
}

export const isSharedProjectThread = (sql: Sql, spaceId: string, threadId: string) => Boolean(queryOne(sql,
  "SELECT 1 AS found FROM threads t JOIN projects p ON p.id = t.project_id WHERE t.id = ? AND t.space_id = ? AND p.entity_type = 'shared_project'", threadId, spaceId));

/** Only the bots: an extension has no business with who the people are. */
export const projectBots = (sql: Sql, threadId: string) => queryAll<Record<string, unknown>>(sql,
  `SELECT m.principal_id AS bot_id, m.role, m.status, m.accepted_preset FROM threads t
     JOIN shared_project_memberships m ON m.project_id = t.project_id AND m.principal_type = 'bot' AND m.status IN ('pending','active')
    WHERE t.id = ? ORDER BY m.created_at, m.principal_id`, threadId);

/** P24.05: change what a bot may do. Less takes effect at once; more, or something different, waits for its
 *  owner to accept, and it keeps only what it already had until then. */
export function changePreset(sql: Sql, spaceId: string, projectId: string, membershipId: string, actorId: string, input: {
  revision?: unknown; preset?: unknown; target?: unknown;
}): SharedResult {
  if (!project(sql, spaceId, projectId)) return notFound();
  const actor = humanRole(sql, projectId, actorId);
  if (!actor) return notFound();
  if (!manages(actor)) return fail(403, "forbidden");
  const row = queryOne<SharedMembership>(sql, "SELECT * FROM shared_project_memberships WHERE id = ? AND project_id = ? AND principal_type = 'bot'", membershipId, projectId);
  if (!row || (row.status !== "pending" && row.status !== "active")) return notFound();
  if (input.revision !== row.revision) return fail(409, "stale_revision");
  if (!isPreset(input.preset) || !validTarget(input.preset, input.target)) return fail(400, "invalid_preset");
  const preset = input.preset, target = preset === "edit_named_target" ? input.target as string : null;
  const current = row.status === "active" ? row.accepted_preset : null;
  const narrower = current !== null && (preset === "read_only" || current === "full"
    || (preset === current && target === row.accepted_target));
  const revision = row.revision + 1, now = new Date().toISOString();
  execute(sql, `UPDATE shared_project_memberships SET requested_preset=?, requested_target=?, accepted_preset=?, accepted_target=?, revision=?, updated_at=? WHERE id=?`,
    preset, target, narrower ? preset : row.accepted_preset, narrower ? target : row.accepted_target, revision, now, row.id);
  return { status: 200, body: { id: row.id, revision, needs_acceptance: !narrower } };
}

/** P24.05: the one human owner hands the Project over only when the successor accepts. */
export function transferOwnership(sql: Sql, spaceId: string, projectId: string, membershipId: string, actorId: string,
  action: "offer-ownership" | "accept-ownership", input: { revision?: unknown }): SharedResult {
  if (!project(sql, spaceId, projectId)) return notFound();
  const actor = humanRole(sql, projectId, actorId);
  if (!actor) return notFound();
  const row = queryOne<SharedMembership>(sql, "SELECT * FROM shared_project_memberships WHERE id = ? AND project_id = ? AND principal_type = 'human' AND status = 'active'", membershipId, projectId);
  if (!row || row.role === "owner") return notFound();
  if (action === "offer-ownership" ? actor !== "owner" : row.principal_id !== actorId) return fail(403, "forbidden");
  if (input.revision !== row.revision) return fail(409, "stale_revision");
  const revision = row.revision + 1, now = new Date().toISOString();
  if (action === "offer-ownership") {
    // One offer at a time.
    execute(sql, "UPDATE shared_project_memberships SET owner_offered_at=NULL, revision=revision+1 WHERE project_id=? AND owner_offered_at IS NOT NULL AND id != ?", projectId, row.id);
    execute(sql, "UPDATE shared_project_memberships SET owner_offered_at=?, revision=?, updated_at=? WHERE id=?", now, revision, now, row.id);
    return { status: 200, body: { id: row.id, revision, offered: true } };
  }
  if (!row.owner_offered_at) return fail(409, "no_ownership_offer");
  execute(sql, "UPDATE shared_project_memberships SET role='admin', revision=revision+1, updated_at=? WHERE project_id=? AND role='owner' AND status='active'", now, projectId);
  execute(sql, "UPDATE shared_project_memberships SET role='owner', owner_offered_at=NULL, revision=?, updated_at=? WHERE id=?", revision, now, row.id);
  execute(sql, "UPDATE projects SET created_by=?, owner_user_id=? WHERE id=? AND space_id=?", actorId, actorId, projectId, spaceId);
  return { status: 200, body: { id: row.id, revision, role: "owner" } };
}

/** P24.05: a bot that changes owner keeps no access until its new owner accepts it again. */
export function suspendBotGrants(sql: Sql, botId: string, now: string): void {
  execute(sql, `UPDATE shared_project_memberships SET status='pending', role='participant', accepted_preset=NULL, accepted_target=NULL,
    accepting_owner_id=NULL, revision=revision+1, updated_at=? WHERE principal_type='bot' AND principal_id=? AND status='active'`, now, botId);
}

/** P24.18: only the owner archives or restores. Nothing is erased; an archived Project takes no new grants. */
export function setArchived(sql: Sql, spaceId: string, projectId: string, actorId: string, archived: boolean): SharedResult {
  if (!project(sql, spaceId, projectId)) return notFound();
  const actor = humanRole(sql, projectId, actorId);
  if (!actor) return notFound();
  if (actor !== "owner") return fail(403, "forbidden");
  const status = archived ? "archived" : "active";
  execute(sql, "UPDATE projects SET status = ? WHERE id = ? AND space_id = ?", status, projectId, spaceId);
  return { status: 200, body: { id: projectId, status } };
}
