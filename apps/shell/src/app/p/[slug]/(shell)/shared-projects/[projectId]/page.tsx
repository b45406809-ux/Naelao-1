"use client";

// A shared project's chat is the same chat a bot has; only who answers differs.

import * as React from "react";
import { useParams } from "next/navigation";
import { Chat } from "@/components/Chat";
import { ChatCanvas } from "@/components/live/ChatCanvas";
import { ProjectTasksCard } from "../ProjectTasksCard";
import { ProjectFilesCard } from "../ProjectFilesCard";
import { ProjectAppsCard } from "../ProjectAppsCard";
import { ProjectKnowledgeCard } from "../ProjectKnowledgeCard";
import { ProjectSchedulesCard } from "../ProjectSchedulesCard";
import { listProjects } from "@/lib/api";
import { botColor, initialOf } from "@/lib/bot-color";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { listSharedMembers, listSharedProjects, setSharedProjectFunding, type SharedMember, type SharedProject } from "@/lib/api/shared-projects";

/** The panels a Project can fill; the rest belong to a bot. */
const PROJECT_TABS = new Set(["files", "knowledge", "apps", "tasks", "sched"] as const);

export default function SharedProjectChatPage() {
  const params = useParams<{ projectId: string }>();
  const { activeSpaceId, supportContact } = useActiveSpace();
  const { session } = useProductAuth();
  const [project, setProject] = React.useState<SharedProject | null | undefined>(undefined);
  const [members, setMembers] = React.useState<SharedMember[]>([]);
  const [funding, setFunding] = React.useState<{ bot: string | null; error: string | null }>({ bot: null, error: null });
  const [botNames, setBotNames] = React.useState<Record<string, string>>({});
  const creds = session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null;

  React.useEffect(() => {
    if (!creds) return;
    let cancelled = false;
    setProject(undefined);
    void listSharedProjects(activeSpaceId, creds)
      .then((all) => { if (!cancelled) setProject(all.data.find((item) => item.id === params.projectId) ?? null); })
      .catch(() => { if (!cancelled) setProject(null); });
    // Who is here, for the members card; the chat works without it.
    void Promise.all([listSharedMembers(activeSpaceId, creds, params.projectId), listProjects(activeSpaceId, creds, { includeSubspaces: true })])
      .then(([listed, bots]) => { if (!cancelled) { setMembers(listed.data); setFunding({ bot: listed.funding_bot_id ?? null, error: null }); setBotNames(Object.fromEntries(bots.map((bot) => [bot.id, bot.name]))); } })
      .catch(() => undefined);
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, params.projectId, session]);

  if (!creds) return null;
  if (project === undefined) return <div className="page-view">Loading…</div>;
  if (!project?.thread_id) return <div className="page-view">This chat is not available to you.</div>;
  const chat = (
    <Chat
      spaceId={activeSpaceId}
      session={creds}
      sessionKey={project.thread_id}
      title={project.title}
      threadId={project.thread_id}
      sharedProject={{ id: project.id, hasBots: Boolean(project.bot_ids?.length) }}
      supportContact={supportContact}
      canvasMode
      {...(project.session_id ? { sessionId: project.session_id } : {})}
    />
  );
  const active = members.filter((member) => member.status === "active");
  const bots = active.filter((member) => member.principal_type === "bot");
  const people = active.length - bots.length;
  const nameOf = (id: string) => botNames[id] ?? "A bot";
  const lead = bots.find((bot) => bot.role === "lead");
  const manages = active.some((member) => member.principal_id === creds.endUserId && (member.role === "owner" || member.role === "admin"));
  const toggleFunding = (enabled: boolean) => void setSharedProjectFunding(activeSpaceId, creds, project.id, enabled)
    .then((result) => setFunding({ bot: result.funding_bot_id, error: null }))
    .catch(() => setFunding((now) => ({ ...now, error: "Choose a lead bot of yours that has a daily limit." })));
  return (
    <div className="bot-workspace bot-workspace-flat" data-testid="project-workspace">
      <ChatCanvas
        kind="group"
        tabs={PROJECT_TABS}
        ownerId={project.thread_id}
        colorSeedId={project.bot_ids?.[0] ?? project.id}
        title={project.title}
        subtitle={bots.length ? `Project · ${bots.map((bot) => nameOf(bot.principal_id)).join(", ")}` : "Project"}
        cards={{
          chat: { title: "Chat", bare: true, body: chat },
          board: { title: "Task board", aside: "Shared by everyone here", body: <ProjectTasksCard spaceId={activeSpaceId} session={creds} projectId={project.id} /> },
          members: { title: "Here", body: <div className="lp-cv-members">
            <p className="lp-cv-note">{people === 1 ? "You" : `You and ${people - 1} more`}</p>
            {bots.map((bot) => <div key={bot.id} className="lp-cv-member">
              <span style={{ background: botColor(bot.principal_id).hex }}>{initialOf(nameOf(bot.principal_id))}</span>
              <div><strong>{nameOf(bot.principal_id)}</strong><small>{bot.role === "lead" ? "Lead bot" : "Bot"}</small></div>
            </div>)}
            {manages && lead && <label className="lp-cv-note">
              <input type="checkbox" checked={funding.bot !== null} onChange={(event) => toggleFunding(event.target.checked)} />{" "}
              Count other people&apos;s bots against {nameOf(lead.principal_id)}&apos;s daily limit
            </label>}
            {funding.error && <p className="lp-cv-note" role="alert">{funding.error}</p>}
            <p className="lp-cv-eyebrow">Files</p>
            <ProjectFilesCard spaceId={activeSpaceId} session={creds} projectId={project.id} />
            <p className="lp-cv-eyebrow">Knowledge</p>
            <ProjectKnowledgeCard spaceId={activeSpaceId} session={creds} projectId={project.id} />
            <p className="lp-cv-eyebrow">Apps</p>
            <ProjectAppsCard spaceId={activeSpaceId} session={creds} projectId={project.id} />
            <p className="lp-cv-eyebrow">Schedules</p>
            <ProjectSchedulesCard spaceId={activeSpaceId} session={creds} projectId={project.id} threadId={project.thread_id} viewerId={creds.endUserId}
              bots={bots.map((bot) => ({ id: bot.principal_id, name: nameOf(bot.principal_id) }))} />
          </div> },
        }}
        renderTab={(key) => key === "files" ? <ProjectFilesCard spaceId={activeSpaceId} session={creds} projectId={project.id} />
          : key === "knowledge" ? <ProjectKnowledgeCard spaceId={activeSpaceId} session={creds} projectId={project.id} />
          : key === "apps" ? <ProjectAppsCard spaceId={activeSpaceId} session={creds} projectId={project.id} />
          : key === "sched" ? <ProjectSchedulesCard spaceId={activeSpaceId} session={creds} projectId={project.id} threadId={project.thread_id!} viewerId={creds.endUserId}
              bots={bots.map((bot) => ({ id: bot.principal_id, name: nameOf(bot.principal_id) }))} />
          : <ProjectTasksCard spaceId={activeSpaceId} session={creds} projectId={project.id} />}
      />
    </div>
  );
}
