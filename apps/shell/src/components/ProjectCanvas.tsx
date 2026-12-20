"use client";

import * as React from "react";
import { listAgentDefinitions, listProjects, type Project, type ThreadSummary } from "@/lib/api";
import type { SessionCredentials } from "@/lib/api";
import { Chat } from "./Chat";
import { chatKind, mentionNamesFor } from "@/lib/chat-kinds";
import { ChatCanvas } from "./live/ChatCanvas";
import { GroupMembersCard } from "./live/GroupMembersCard";
import { GroupTaskBoard } from "./GroupTaskBoard";
import { AssistantSidePanelBody, type SidePanelTab } from "./AssistantSidePanels";
import { CanvasContainer, type CanvasView } from "./CanvasContainer";
import { pauseNotice } from "@/lib/pause-notice";
import { LiveBriefCard } from "./live/LiveBriefCard";
import { LiveBrowserView } from "./live/LiveBrowserView";
import { GroupCreatedDialog, GroupInviteDialog } from "./live/GroupInviteDialog";
import { useActiveSpace } from "@/lib/active-space-context";
import type { CanvasTabKey } from "@/lib/canvas-layout";

/** + Tabs picker entries backed by the existing assistant side panels or canvas views. */
const TAB_PANELS: Partial<Record<CanvasTabKey, SidePanelTab>> = {
  files: "files", tasks: "tasks", memory: "memory", inbox: "notifications", sched: "crons",
  helpers: "sub-agents", skills: "skills", channels: "channels", local: "local-machine", model: "config",
};
const TAB_VIEWS: Partial<Record<CanvasTabKey, CanvasView>> = { terminal: "terminal", code: "code", computer: "gui", web: "micro-app" };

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
  const { activeSpaceId, isChildSpace } = useActiveSpace();
  // Decided from the thread itself (not the async member lookup) so the canvas kind, and with it
  // the mounted Chat, never flips while the group's names load.
  const isGroup = (thread.bot_group_members?.some((member) => member.status === "accepted") ?? false) || Boolean(groupProjectIds);
  const hostBotId = group?.rootProjectId ?? thread.group_host_bot_id ?? thread.project_id ?? project.id;
  const viewerBotId = project.id;
  // D03.M2.3: the banner explains why replies wait; the chat kind picks the wording.
  const pauseText = pauseNotice({ paused: Boolean(project.bot_paused), kind: chatKind(thread), botName: project.name });

  const chat = (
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
      canvasMode
      {...(thread.session_id ? { sessionId: thread.session_id } : {})}
      {...(group ? { group: { ...group, viewerBotId: project.id, viewerAccessPreset: thread.viewer_group_access_presets?.[project.id] ?? null } } : { chatKind: chatKind(thread), mentionNames: mentionNamesFor(project, project.role === "space" ? "Space bot" : null) })}
      {...(initialMessage ? { initialMessage } : {})}
    />
  );

  const renderTab = (key: CanvasTabKey) => {
    const view = TAB_VIEWS[key];
    // D08b.M3.i: the Computer view tab shows a task browser when one is open (groups have no Brief card).
    if (key === "computer") return <LiveBrowserView spaceId={spaceId} threadKey={thread.id} explicitSessionId={thread.session_id ?? null} creds={session}
      fallback={<CanvasContainer project={project} spaceId={spaceId} creds={session} standalone canvasView="gui" />} />;
    if (view) return <CanvasContainer project={project} spaceId={spaceId} creds={session} standalone canvasView={view} />;
    const panel = TAB_PANELS[key];
    if (!panel) return null;
    return (
      <AssistantSidePanelBody
        spaceId={spaceId}
        session={session}
        tab={panel}
        agentId={project.role !== "space" ? project.default_agent_id : undefined}
        projectId={project.id}
        projectAgentIds={project.allowed_agent_ids}
        sessionId={thread.session_id}
        isChildSpace={isChildSpace && activeSpaceId === spaceId}
      />
    );
  };

  const [inviteOpen, setInviteOpen] = React.useState(false);
  const [created, setCreated] = React.useState<{ invited: number } | null>(null);
  React.useEffect(() => {
    // The create-group flow lands here with ?group_created=<invites>; show the welcome once.
    const params = new URLSearchParams(window.location.search);
    const value = params.get("group_created");
    if (value === null) return;
    setCreated({ invited: Number(value) || 0 });
    params.delete("group_created");
    const query = params.toString();
    window.history.replaceState({}, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
  }, []);

  if (isGroup) {
    const names = (group?.members ?? []).map((member) => member.botName);
    const memberIds = (thread.bot_group_members ?? []).map((member) => member.bot_id);
    const memberNames = Object.fromEntries((thread.bot_group_members ?? []).map((member) => [member.bot_id, member.bot_name ?? "Bot"]));
    const viewerOwnsHost = (thread.viewer_group_bot_ids ?? [viewerBotId]).includes(hostBotId);
    const groupTitle = thread.title ?? "Group chat";
    return <div className="bot-workspace bot-workspace-flat" data-testid="project-workspace">
      {pauseText ? <p role="status" className="lp-bs-paused">{pauseText}</p> : null}
      <ChatCanvas
        kind="group"
        ownerId={thread.id}
        colorSeedId={hostBotId}
        title={groupTitle}
        subtitle={names.length ? `Group · ${names.join(", ")}` : "Group"}
        headerActions={viewerOwnsHost ? <button type="button" className="lp-cv-pill" onClick={() => setInviteOpen(true)}>Invite bot</button> : undefined}
        cards={{
          chat: { title: "Chat", bare: true, body: chat },
          board: {
            title: "Task board",
            aside: "Shared by everyone here",
            body: <GroupTaskBoard spaceId={spaceId} threadId={thread.id} botId={viewerBotId} hostBotId={hostBotId} acceptedPreset={thread.viewer_group_access_presets?.[viewerBotId] ?? null} session={session} memberNames={memberNames} />,
          },
          members: { title: "In this group", body: <GroupMembersCard thread={thread} members={group?.members ?? []} hostBotId={hostBotId} viewerBotId={viewerBotId} /> },
        }}
        renderTab={renderTab}
      />
      {inviteOpen && <GroupInviteDialog spaceId={spaceId} threadId={thread.id} session={session} memberIds={memberIds} onClose={() => setInviteOpen(false)} />}
      {created && !inviteOpen && (
        <GroupCreatedDialog
          title={groupTitle}
          invited={created.invited}
          onInvite={viewerOwnsHost ? () => { setCreated(null); setInviteOpen(true); } : undefined}
          onClose={() => setCreated(null)}
        />
      )}
    </div>;
  }

  // A bot with its own app canvas (extension mount or app id) keeps it as the main card; every
  // other bot shows its newest file as the Brief.
  const hasAppCanvas = Boolean(project.channel_config?.app_id) || project.viewport_config?.component === "CanvasMount";
  return <div className="bot-workspace bot-workspace-flat" data-testid="project-workspace">
    {pauseText ? <p role="status" className="lp-bs-paused">{pauseText}</p> : null}
    <ChatCanvas
      kind="bot"
      ownerId={project.id}
      colorSeedId={project.id}
      title={project.name}
      subtitle={thread.title ?? undefined}
      cards={{
        main: { title: "Brief", bare: true, body: hasAppCanvas
          ? <CanvasContainer project={project} spaceId={spaceId} creds={session} standalone canvasView="deliverable" />
          : <LiveBrowserView spaceId={spaceId} threadKey={thread.id} explicitSessionId={thread.session_id ?? null} creds={session}
              fallback={<LiveBriefCard spaceId={spaceId} projectId={project.id} botName={project.name} creds={session} />} /> },
        chat: { title: "Chat", bare: true, body: chat },
      }}
      renderTab={renderTab}
    />
  </div>;
}
