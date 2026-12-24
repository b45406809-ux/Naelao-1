import { execute, queryAll, queryOne } from "@naelao/db";
import { addOwnerMembership } from "./shared-project-members.js";

type Sql = Parameters<typeof queryOne>[0];

// P24.15: what converting each existing Group into a shared Project would do. It only reads; nothing is granted or
// moved. A Group with anything missing or disputed stays where it is, with the reason.

export interface GroupConversionPreview {
  source_thread_id: string; destination_project_id: string | null; title: string | null; host_bot_id: string | null;
  owner_user_id: string | null; phase: "eligible" | "quarantined"; reason: string | null; source_revision: string;
  counts: { accepted_guests: number; pending_guests: number; messages: number };
}

interface Member { member_bot_id: string; bot_owner_user_id: string; role: "host" | "guest"; status: string;
  accepted_preset: string | null; group_pool_enabled: number; updated_at: string }

export function previewGroupConversion(sql: Sql, spaceId: string): GroupConversionPreview[] {
  const threads = queryAll<{ id: string; title: string | null; session_id: string | null }>(sql,
    `SELECT t.id, t.title, t.session_id FROM threads t WHERE t.space_id = ? AND t.status = 'active'
      AND (t.group_project_ids IS NOT NULL OR EXISTS (SELECT 1 FROM bot_group_memberships m WHERE m.group_thread_id = t.id))
      ORDER BY t.id LIMIT 500`, spaceId);
  const botOwner = (botId: string) => queryOne<{ created_by: string | null }>(sql,
    "SELECT created_by FROM projects WHERE id = ? AND space_id = ? AND entity_type = 'bot' AND status = 'active'", botId, spaceId)?.created_by ?? null;
  return threads.map((thread) => {
    const members = queryAll<Member>(sql, `SELECT member_bot_id, bot_owner_user_id, role, status, accepted_preset, group_pool_enabled, updated_at
      FROM bot_group_memberships WHERE group_thread_id = ? AND space_id = ?`, thread.id, spaceId);
    const hosts = members.filter((member) => member.role === "host" && member.status === "accepted");
    const guests = members.filter((member) => member.role === "guest");
    const accepted = guests.filter((member) => member.status === "accepted");
    const host = hosts.length === 1 ? hosts[0]! : null;
    const messages = thread.session_id
      ? queryOne<{ n: number }>(sql, "SELECT COUNT(*) AS n FROM messages WHERE session_id = ?", thread.session_id)!.n : 0;
    const ownsNow = (member: Member) => botOwner(member.member_bot_id) === member.bot_owner_user_id;
    const reason = !host ? (hosts.length ? "several_hosts" : "no_accepted_host")
      : !ownsNow(host) ? "stale_host_ownership"
      : !queryOne(sql, "SELECT 1 AS live FROM space_members WHERE space_id = ? AND user_id = ?", spaceId, host.bot_owner_user_id) ? "owner_not_in_space"
      : accepted.some((member) => !ownsNow(member)) ? "stale_guest_ownership"
      : accepted.some((member) => !member.accepted_preset) ? "guest_without_accepted_access"
      : host.group_pool_enabled === 1 && !queryOne(sql, "SELECT 1 AS capped FROM projects WHERE id = ? AND daily_spend_cap_credits > 0", host.member_bot_id) ? "shared_funding_needs_review"
      : null;
    return {
      source_thread_id: thread.id, destination_project_id: reason ? null : `shp_from_${thread.id}`, title: thread.title,
      host_bot_id: host?.member_bot_id ?? null, owner_user_id: reason ? null : host!.bot_owner_user_id,
      phase: reason ? "quarantined" : "eligible", reason,
      source_revision: `${members.map((member) => member.updated_at).sort().at(-1) ?? "legacy"}:${messages}`,
      counts: { accepted_guests: accepted.length, pending_guests: guests.filter((member) => member.status === "pending").length, messages },
    };
  });
}

/**
 * P24.16/17: turns one eligible Group into a shared Project. The chat keeps its thread, session and message ids;
 * only where the thread belongs changes. Call inside one transaction, so there is never a half-moved Group or two
 * writable copies. Nothing of the host bot's own workspace, memory or keys moves.
 */
export function convertGroup(sql: Sql, spaceId: string, threadId: string, actorId: string, actorManagesSpace: boolean): { status: number; body: Record<string, unknown> } {
  const found = previewGroupConversion(sql, spaceId).find((row) => row.source_thread_id === threadId);
  if (!found) {
    const done = queryOne<{ project_id: string; owner_user_id: string }>(sql,
      "SELECT project_id, owner_user_id FROM shared_project_conversions WHERE source_thread_id = ? AND space_id = ?", threadId, spaceId);
    return done && (done.owner_user_id === actorId || actorManagesSpace)
      ? { status: 200, body: { id: done.project_id, converted: false } } : { status: 404, body: { error_code: "not_found" } };
  }
  if (found.owner_user_id !== null && found.owner_user_id !== actorId && !actorManagesSpace) return { status: 404, body: { error_code: "not_found" } };
  if (found.phase !== "eligible") return { status: 409, body: { error_code: "group_not_eligible", reason: found.reason } };
  const id = found.destination_project_id!, owner = found.owner_user_id!, now = new Date().toISOString();
  const members = queryAll<Member & { requested_preset: string | null; requested_target: string | null; accepted_target: string | null; invited_by: string | null }>(sql,
    "SELECT * FROM bot_group_memberships WHERE group_thread_id = ? AND space_id = ?", threadId, spaceId);
  const base = (found.title ?? "").trim().slice(0, 100) || "Group";
  let title = base;
  for (let n = 2; queryOne(sql, "SELECT 1 AS taken FROM projects WHERE space_id = ? AND name = ?", spaceId, title); n++) title = `${base} ${n}`;
  execute(sql, `INSERT INTO projects (id, space_id, name, description, status, kind, created_at, visibility, created_by, entity_type)
    VALUES (?, ?, ?, '', 'active', 'DualPane', ?, 'private', ?, 'shared_project')`, id, spaceId, title, now, owner);
  addOwnerMembership(sql, spaceId, id, owner, now);
  const add = (type: "human" | "bot", principal: string, role: string, status: "active" | "pending", preset: [string | null, string | null],
    accepted: [string | null, string | null], acceptingOwner: string | null, inviter: string) => execute(sql,
    `INSERT INTO shared_project_memberships(id,space_id,project_id,principal_type,principal_id,role,status,requested_preset,requested_target,
      accepted_preset,accepted_target,accepting_owner_id,inviter_id,revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)`,
    crypto.randomUUID(), spaceId, id, type, principal, role, status, ...preset, ...accepted, acceptingOwner, inviter, now, now);
  const people = new Set([owner]);
  for (const member of members) {
    if (member.status === "accepted") {
      const host = member.role === "host";
      // The host bot had its own owner's full say in the Group and accepted no grant; here it starts read-only.
      add("bot", member.member_bot_id, host ? "lead" : "participant", "active",
        [host ? "read_only" : member.requested_preset, host ? null : member.requested_target],
        [host ? "read_only" : member.accepted_preset, host ? null : member.accepted_target], member.bot_owner_user_id, member.invited_by ?? owner);
      // A guest bot's owner could read the Group; they stay able to read the Project.
      if (!people.has(member.bot_owner_user_id)) {
        people.add(member.bot_owner_user_id);
        add("human", member.bot_owner_user_id, "member", "active", [null, null], [null, null], member.bot_owner_user_id, owner);
      }
    } else if (member.status === "pending") {
      add("bot", member.member_bot_id, "participant", "pending", [member.requested_preset, member.requested_target], [null, null], null, member.invited_by ?? owner);
    }
  }
  // A Group whose host paid for guests keeps that: the same bot's daily limit stands behind the Project.
  if (members.some((member) => member.role === "host" && member.status === "accepted" && member.group_pool_enabled === 1)) {
    const host = members.find((member) => member.role === "host" && member.status === "accepted")!;
    execute(sql, "INSERT INTO shared_project_funding(project_id,space_id,bot_id,enabled_by,created_at) VALUES(?,?,?,?,?)", id, spaceId, host.member_bot_id, host.bot_owner_user_id, now);
  }
  execute(sql, "INSERT INTO shared_project_conversions(source_thread_id,space_id,project_id,owner_user_id,source_revision,group_members_json,converted_by,created_at) VALUES(?,?,?,?,?,?,?,?)",
    threadId, spaceId, id, owner, found.source_revision, JSON.stringify(members), actorId, now);
  execute(sql, "DELETE FROM bot_group_memberships WHERE group_thread_id = ? AND space_id = ?", threadId, spaceId);
  execute(sql, "UPDATE threads SET project_id = ?, group_project_ids = NULL, thread_kind = 'primary', updated_at = ? WHERE id = ? AND space_id = ?", id, now, threadId, spaceId);
  return { status: 201, body: { id, title, thread_id: threadId, converted: true } };
}
