"use client";

// A shared project's chat is the same chat a bot has; only who answers differs.

import * as React from "react";
import { useParams } from "next/navigation";
import { Chat } from "@/components/Chat";
import { useProductAuth } from "@/lib/auth-provider";
import { useActiveSpace } from "@/lib/active-space-context";
import { listSharedProjects, type SharedProject } from "@/lib/api/shared-projects";

export default function SharedProjectChatPage() {
  const params = useParams<{ projectId: string }>();
  const { activeSpaceId, supportContact } = useActiveSpace();
  const { session } = useProductAuth();
  const [project, setProject] = React.useState<SharedProject | null | undefined>(undefined);
  const creds = session ? { sessionToken: session.session_token, endUserId: session.end_user_id } : null;

  React.useEffect(() => {
    if (!creds) return;
    let cancelled = false;
    setProject(undefined);
    void listSharedProjects(activeSpaceId, creds)
      .then((all) => { if (!cancelled) setProject(all.data.find((item) => item.id === params.projectId) ?? null); })
      .catch(() => { if (!cancelled) setProject(null); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSpaceId, params.projectId, session]);

  if (!creds) return null;
  if (project === undefined) return <div className="page-view">Loading…</div>;
  if (!project?.thread_id) return <div className="page-view">This chat is not available to you.</div>;
  return (
    <Chat
      spaceId={activeSpaceId}
      session={creds}
      sessionKey={project.thread_id}
      title={project.title}
      threadId={project.thread_id}
      sharedProject={{ id: project.id, botNames: project.bot_names ?? {} }}
      supportContact={supportContact}
      canvasMode
      {...(project.session_id ? { sessionId: project.session_id } : {})}
    />
  );
}
