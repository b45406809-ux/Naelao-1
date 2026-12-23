import { queryAll, queryOne } from "@naelao/db";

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
      : host.group_pool_enabled === 1 ? "shared_funding_needs_review"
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
