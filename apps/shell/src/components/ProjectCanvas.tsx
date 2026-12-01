"use client";

import * as React from "react";
import { listAgentDefinitions, listProjects, type Project, type ThreadSummary } from "@/lib/api";
import type { SessionCredentials } from "@/lib/api";
import { PrivateScratchpad } from "./PrivateScratchpad";
import { Chat } from "./Chat";

export function ProjectCanvas({ project, threads, thread, spaceId, slug, session, supportContact, initialMessage }: { project: Project; threads: ThreadSummary[]; thread: ThreadSummary; spaceId: string; slug: string; session: SessionCredentials; supportContact?: string | null; initialMessage?: string }) {
  const [group, setGroup] = React.useState<{ members: Array<{ agentId: string; botName: string; projectId: string; projectName: string }>; names: Record<string, string>; rootProjectId: string } | null>(null);
  const groupProjectIds = thread.group_project_ids && thread.group_project_ids.length >= 2 ? thread.group_project_ids : null;
  React.useEffect(() => {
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
  if (thread.thread_tier === "tier_4_scratchpad") return thread.session_id ? <PrivateScratchpad spaceId={spaceId} sessionId={thread.session_id} session={session} /> : <p>Scratchpad session unavailable.</p>;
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
      {...(group ? { group } : {})}
      {...(initialMessage ? { initialMessage } : {})}
    />
  </div>;
}
