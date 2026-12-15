"use client";

/** A bot's Groups tab: every group chat this bot hosts, is in, or is invited to. */
import * as React from "react";
import Link from "next/link";
import { listThreads, type SessionCredentials, type ThreadSummary } from "@/lib/api";
import { botChatHref } from "@/lib/bot-routes";
import { LiveBotAvatar } from "@/components/live/LivePage";

export function botGroupThreads(threads: ThreadSummary[], botId: string): ThreadSummary[] {
  return threads
    .filter((thread) => !thread.parent_thread_id && (thread.bot_group_members?.some((member) => member.bot_id === botId)
      || ((thread.group_project_ids?.length ?? 0) >= 2 && thread.group_project_ids?.includes(botId))))
    .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime());
}

export function BotGroupsList({ spaceId, slug, botId, botName, session, onNewGroup }: {
  spaceId: string; slug: string; botId: string; botName: string; session: SessionCredentials; onNewGroup?: () => void;
}) {
  const [groups, setGroups] = React.useState<ThreadSummary[] | null>(null);
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    let live = true;
    listThreads(spaceId, session)
      .then((rows) => { if (live) setGroups(botGroupThreads(rows, botId)); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [spaceId, botId, session]);

  return (
    <section className="lp-bx-card" aria-labelledby="bs-group-list">
      <div className="lp-bx-groups-head">
        <h2 id="bs-group-list" className="lp-bs-title">Groups {botName} is in</h2>
        {onNewGroup && <button type="button" className="lp-bx-link" onClick={onNewGroup}>New group →</button>}
      </div>
      {failed ? <p className="lp-bx-muted">Couldn’t load groups. Refresh to try again.</p>
        : groups === null ? <p className="lp-bx-muted">Loading…</p>
        : groups.length === 0 ? <p className="lp-bx-muted">{botName} isn’t in any group yet.</p>
        : (
          <div className="lp-bx-group-grid">
            {groups.map((thread) => {
              const members = thread.bot_group_members ?? (thread.group_project_ids ?? []).map((id) => ({ bot_id: id, bot_name: undefined, role: "guest" as const, status: "accepted" as const }));
              const mine = members.find((member) => member.bot_id === botId);
              const role = mine?.role === "host" ? "Host" : mine?.status === "pending" ? "Invited" : "Guest";
              return (
                <Link key={thread.id} className="lp-bx-group lp-bx-group-open" href={botChatHref(slug, botId, thread.id)}>
                  <span className="lp-bx-stack">
                    {members.slice(0, 3).map((member) => <LiveBotAvatar key={member.bot_id} id={member.bot_id} name={member.bot_name ?? "Bot"} size={24} />)}
                  </span>
                  <span className="lp-bx-group-text">
                    <strong>{thread.title ?? "Bot group"}</strong>
                    <span>{role} · {members.length} bot{members.length === 1 ? "" : "s"}{members.some((member) => member.status === "pending") ? " · invites pending" : ""}</span>
                  </span>
                </Link>
              );
            })}
          </div>
        )}
    </section>
  );
}
