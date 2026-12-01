"use client";

import * as React from "react";
import { listAgentDefinitions, type Project, type ThreadSummary } from "@/lib/api";
import type { SessionCredentials } from "@/lib/api";
import { PrivateScratchpad } from "./PrivateScratchpad";
import { Chat } from "./Chat";

export function ProjectCanvas({ project, threads, thread, spaceId, slug, session, supportContact }: { project: Project; threads: ThreadSummary[]; thread: ThreadSummary; spaceId: string; slug: string; session: SessionCredentials; supportContact?: string | null }) {
  const [agentNames, setAgentNames] = React.useState<Record<string, string>>({});
  const groupIds = thread.group_agent_ids && thread.group_agent_ids.length >= 2 ? thread.group_agent_ids : null;
  React.useEffect(() => {
    if (!groupIds) return;
    let cancelled = false;
    void listAgentDefinitions(spaceId, session).then((defs) => {
      if (cancelled) return;
      const next: Record<string, string> = {};
      for (const d of defs) if (d.name) next[d.id] = d.name;
      setAgentNames(next);
    }).catch(() => { /* names fall back to a readable id */ });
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
      {...(groupIds ? { group: { agentIds: groupIds, names: agentNames } } : {})}
    />
  </div>;
}
