"use client";

import * as React from "react";
import { listAgentDefinitions, listProjects, type Project, type ThreadSummary } from "@/lib/api";
import type { SessionCredentials } from "@/lib/api";
import { Chat } from "./Chat";
import { chatKind, mentionNamesFor } from "@/lib/chat-kinds";

export function ProjectCanvas({ project, threads, thread, spaceId, slug, session, supportContact, initialMessage }: { project: Project; threads: ThreadSummary[]; thread: ThreadSummary; spaceId: string; slug: string; session: SessionCredentials; supportContact?: string | null; initialMessage?: string }) {
  const [group, setGroup] = React.useState<{ members: Array<{ agentId: string; botName: string; projectId: string; projectName: string }>; names: Record<string, string>; rootProjectId: string } | null>(null);
  const groupProjectIds = thread.group_project_ids && thread.group_project_ids.length >= 2 ? thread.group_project_ids : null;
  React.useEffect(() => {
    const ownerControlledMembers = thread.bot_group_members?.filter((member) => member.status === "accepted") ?? [];
    if (ownerControlledMembers.length > 0) {
      const members = ownerControlledMembers.map((member) => ({
        agentId: member.agent_id ?? "",
        botName: member.bot_name ?? "Bot",
        projectId: member.bot_id,
        projectName: member.bot_name ?? "Bot",
      }));
      const names: Record<string, string> = {};
      for (const member of members) if (member.agentId) {
        names[member.agentId] = member.botName;
        names[member.agentId.replace(/^[^:]*:/, "")] = member.botName;
      }
      setGroup({ members, names, rootProjectId: thread.group_host_bot_id ?? thread.project_id ?? members[0]!.projectId });
      return;
    }
    if (!groupProjectIds) { setGroup(null); return; }
    let cancelled = false;
    void Promise.all([listProjects(spaceId, session, { includeSubspaces: true }), listAgentDefinitions(spaceId, session)]).then(([projects, defs]) => {
      if (cancelled) return;
      const members: Array<{ agentId: string; botName: string; projectId: string; projectName: string }> = [];
      const names: Record<string, string> = {};
      for (const pid of groupProjectIds) {
        const p = projects.find((item) => item.id === pid);
        if (!p) continue;
        const agentId = p.default_agent_id ?? "";
        const def = defs.find((d) => d.id === agentId || d.id === agentId.replace(/^[^:]*:/, ""));
        const botName = def?.name ?? `${p.name} Bot`;
        members.push({ agentId, botName, projectId: p.id, projectName: p.name });
        if (agentId) { names[agentId] = botName; names[agentId.replace(/^[^:]*:/, "")] = botName; }
      }
      setGroup({ members, names, rootProjectId: thread.project_id ?? groupProjectIds[0]! });
    }).catch(() => { /* member bar is omitted; chat still works as a plain thread */ });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spaceId, thread.id]);
  return <div className="project-workspace project-workspace-flat" data-testid="project-workspace">
    <Chat
      spaceId={spaceId}
      session={session}
      sessionKey={thread.id}
      title={thread.title ?? "Thread"}
      {...(supportContact !== undefined ? { supportContact } : {})}
      threadId={thread.id}
      projectId={project.id}
      project={project}
      projectThreads={threads}
      slug={slug}
      {...(thread.session_id ? { sessionId: thread.session_id } : {})}
      {...(group ? { group: { ...group, viewerBotId: project.id, viewerAccessPreset: thread.viewer_group_access_presets?.[project.id] ?? null } } : { chatKind: chatKind(thread), mentionNames: mentionNamesFor(project, project.role === "space" ? "Space bot" : null) })}
      {...(initialMessage ? { initialMessage } : {})}
    />
  </div>;
}
