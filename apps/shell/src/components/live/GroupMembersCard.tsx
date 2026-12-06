"use client";

import * as React from "react";
import type { ThreadSummary } from "@/lib/api";
import { botColor, initialOf } from "@/lib/bot-color";

type GroupMember = { agentId: string; botName: string; projectId: string; projectName: string };

/** The group canvas "In this group" card: the person, then each bot with its host/guest role.
 *  Invited bots that haven't been accepted by their owner show as invited. */
export function GroupMembersCard({ thread, members, hostBotId, viewerBotId }: {
  thread: ThreadSummary;
  members: GroupMember[];
  hostBotId: string;
  viewerBotId: string;
}) {
  const rows = React.useMemo(() => {
    const byId = new Map<string, { id: string; name: string; role: "host" | "guest"; pending: boolean }>();
    for (const member of thread.bot_group_members ?? []) {
      byId.set(member.bot_id, { id: member.bot_id, name: member.bot_name ?? "Bot", role: member.role, pending: member.status !== "accepted" });
    }
    for (const member of members) {
      const known = byId.get(member.projectId);
      byId.set(member.projectId, {
        id: member.projectId,
        name: member.botName,
        role: known?.role ?? (member.projectId === hostBotId ? "host" : "guest"),
        pending: known?.pending ?? false,
      });
    }
    return [...byId.values()].sort((a, b) => (a.role === b.role ? 0 : a.role === "host" ? -1 : 1));
  }, [thread.bot_group_members, members, hostBotId]);

  return (
    <div className="lp-cv-members">
      <div className="lp-cv-member">
        <span style={{ background: "var(--lp-ink, #17181C)" }}>Y</span>
        <div>
          <strong>You</strong>
          <small>{viewerBotId === hostBotId ? "Host" : "Member"}</small>
        </div>
      </div>
      {rows.map((row) => (
        <div key={row.id} className="lp-cv-member">
          <span style={{ background: botColor(row.id).hex }}>{initialOf(row.name)}</span>
          <div>
            <strong>{row.name}</strong>
            <small>
              {row.role === "host" ? "Host bot" : "Guest bot"}
              {row.id === viewerBotId ? " · yours" : ""}
              {row.pending ? " · invited" : ""}
            </small>
          </div>
        </div>
      ))}
      {rows.length === 0 && <p className="lp-cv-note">Loading the bots in this group…</p>}
      <p className="lp-cv-note">Up to 5 bots. Guest bots join only when their owner accepts, and never see their owner's private chats.</p>
    </div>
  );
}
