"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { actOnSharedMembership, convertGroupToProject, createSharedProject, deleteSharedProject, listConvertibleGroups, setSharedProjectArchived, type SharedInvitation, type SharedProject } from "@/lib/api/shared-projects";
import { ProjectTile } from "../avatar";
import { Button, Empty, Field, Input, Menu, More, PanelHead, Row, Rows, Segment, useFeedback, useLoad } from "../kit";
import { useShell } from "../shell/ShellData";
import { Problem, errorText, useAct } from "./people/parts";
import { accessMeans, accessName, staysReason } from "./people/words";
import type { PanelProps } from "./registry";
import { count, names, shortDate } from "./work/format";

function NewProject({ spaceId, session, onClose }: Pick<PanelProps, "spaceId" | "session"> & { onClose: () => void }) {
  const { go, reloadProjects } = useShell();
  const { busy, error, act } = useAct();
  const [title, setTitle] = React.useState("");
  // The same key goes with every retry, so a lost answer never makes two projects.
  const key = React.useRef("");
  const create = (event: React.FormEvent) => {
    event.preventDefault();
    const name = title.trim();
    if (!name) return;
    key.current ||= crypto.randomUUID();
    void act("new", async () => { const made = await createSharedProject(spaceId, session, name, key.current); reloadProjects(); go(`shared-projects/${made.id}`); });
  };
  return (
    <form onSubmit={create} className="n-stack" style={{ padding: "6px 0 14px" }}>
      <Field label="What is the project called?" hint="Then add the people and bots who work on it."><Input autoFocus maxLength={80} placeholder="Tender to quote" value={title} onChange={(event) => { setTitle(event.target.value); key.current = ""; }} /></Field>
      <Problem>{error}</Problem>
      <div className="n-line"><Button type="submit" tone="dark" size="big" busy={busy === "new"} disabled={!title.trim()}>Create project</Button><Button size="big" onClick={onClose}>Cancel</Button></div>
    </form>
  );
}

export default function Projects({ spaceId, session, small, rest }: PanelProps) {
  const { projects, invitations, reloadProjects, botById, go } = useShell();
  const { say, confirm } = useFeedback();
  const { busy, error, act } = useAct();
  const [tab, setTab] = React.useState<"all" | "mine" | "shared">("all");
  const older = useLoad(async () => small ? [] : (await listConvertibleGroups(spaceId, session)).data, [spaceId, small]);
  const mine = (project: SharedProject) => project.created_by === session.endUserId;
  const active = projects.filter((project) => project.status !== "archived"), away = projects.filter((project) => project.status === "archived");
  const shown = active.filter((project) => tab === "all" || mine(project) === (tab === "mine"));
  const making = rest[0] === "new" && !small;
  const withBots = (project: SharedProject) => { const list = (project.bot_ids ?? []).map((id) => botById(id)?.name).filter((name): name is string => Boolean(name)); return list.length ? `With ${names(list)}` : "No bots yet"; };
  const answer = (invitation: SharedInvitation, action: "accept" | "decline") => void act(invitation.id, async () => {
    try { await actOnSharedMembership(spaceId, session, invitation.project_id, invitation.id, action, { revision: invitation.revision }); } finally { reloadProjects(); }
    if (action === "accept" && invitation.principal_type === "human") go(`shared-projects/${invitation.project_id}`);
  }, action === "accept" ? invitation.principal_type === "bot" ? `${invitation.bot_name ?? "Your bot"} is in ${invitation.title}` : `You joined ${invitation.title}` : "Declined");
  const archive = (project: SharedProject, on: boolean) => act(project.id, async () => { try { await setSharedProjectArchived(spaceId, session, project.id, on); } finally { reloadProjects(); } }, on ? `${project.title} is put away` : `${project.title} is back`, on ? () => void archive(project, false) : undefined);
  const erase = (project: SharedProject) => confirm({ title: `Delete ${project.title}?`, text: "Its chat and files are erased for everyone after 30 days. Until then you can restore it.", yes: "Delete", red: true, run: async () => { try { await deleteSharedProject(spaceId, session, project.id); } catch (cause) { throw new Error(errorText(cause)); } finally { reloadProjects(); } say(t("t.deletedIn30", { name: project.title })); } });

  const invites = invitations.map((invitation) => {
    const isBot = invitation.principal_type === "bot", bot = invitation.bot_name ?? "your bot";
    return (
      <div key={invitation.id} className="n-soft" style={{ flexWrap: "wrap", padding: "12px 16px", borderRadius: 16 }}>
        <span style={{ flex: "1 1 200px", minWidth: 0 }}><strong>{invitation.title}</strong><br /><span className="n-grey n-small">{isBot ? `Wants ${bot}: ${accessName(invitation.requested_preset).toLowerCase()}. ${accessMeans(invitation.requested_preset)}` : "You are invited to work on this project"}</span></span>
        {invitation.status === "pending" ? <Button size="small" onClick={() => answer(invitation, "decline")}>Decline</Button> : null}
        <Button size="small" tone="dark" busy={busy === invitation.id} onClick={() => answer(invitation, "accept")}>{isBot ? `Let ${bot} in` : "Join project"}</Button>
      </div>);
  });

  if (small) return (
    <><PanelHead title="Projects" />
      <div style={{ marginTop: 8 }}>{invitations.length ? <Row title={count(invitations.length, "invite")} sub="Waiting for you" onOpen={() => go("shared-projects")} /> : null}
        {active.length ? <Rows>{active.slice(0, 5).map((project) => <Row key={project.id} lead={<ProjectTile id={project.id} size={28} />} title={project.title} sub={withBots(project)} onOpen={() => go(`shared-projects/${project.id}`)} />)}</Rows>
          : invitations.length ? null : <Empty title="No projects yet"><Button tone="soft" size="small" icon="plus" onClick={() => go("shared-projects/new")}>New project</Button></Empty>}</div></>);

  return (
    <>
      <PanelHead title="Projects">
        {active.some((project) => !mine(project)) ? <Segment label="Which projects" value={tab} onChange={setTab} options={[{ value: "all", label: "All" }, { value: "mine", label: "Mine" }, { value: "shared", label: "Shared with me" }]} /> : null}
        {making ? null : <span className="n-actions"><Button tone="dark" icon="plus" onClick={() => go("shared-projects/new")}>New project</Button></span>}
      </PanelHead>
      <div className="n-stack" style={{ marginTop: 12 }}>
        <Problem>{error}</Problem>
        {making ? <NewProject spaceId={spaceId} session={session} onClose={() => go("shared-projects")} /> : null}
        {invites}
        {shown.length ? <div className="n-grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(240px, 100%), 1fr))" }}>{shown.map((project) => (
          <div key={project.id} className="n-tilebtn" style={{ minHeight: 118, position: "relative" }}>
            <span className="n-line" style={{ flexWrap: "nowrap" }}><ProjectTile id={project.id} size={32} />
              <button type="button" className="n-row-title" style={{ flex: 1, minWidth: 0, fontSize: 15 }} onClick={() => go(`shared-projects/${project.id}`)}>{project.title}<span aria-hidden="true" style={{ position: "absolute", inset: 0 }} /></button>
              {mine(project) ? <span style={{ position: "relative", zIndex: 1 }}><Menu label={`More for ${project.title}`} items={[{ label: "Put away", icon: "folder", onSelect: () => void archive(project, true) }]} /></span> : null}</span>
            <span className="n-grey">{withBots(project)}</span>
            <span className="n-grey n-small" style={{ marginTop: "auto" }}>{mine(project) ? "Yours" : "Shared with you"}, since {shortDate(project.created_at)}</span>
          </div>))}</div>
          : making || invites.length ? null : <Empty title={active.length ? "Nothing here" : "No projects yet"}><span>A project is one chat, one set of files and one task list for the people and bots who work on the same thing.</span>{active.length ? null : <Button tone="soft" icon="plus" onClick={() => go("shared-projects/new")}>New project</Button>}</Empty>}
        {away.length ? <More title={`Put away (${away.length})`}><Rows>{away.map((project) => <Row key={project.id} lead={<ProjectTile id={project.id} size={28} />} title={project.title} sub={project.deletes_after ? `Will be deleted on ${shortDate(project.deletes_after)}` : null}>
          {mine(project) ? <><Button size="small" busy={busy === project.id} onClick={() => void archive(project, false)}>Restore</Button>{project.deletes_after ? null : <Button size="small" onClick={() => erase(project)}>Delete</Button>}</> : null}</Row>)}</Rows></More> : null}
        {older.data?.length ? <More title={`Older shared chats (${older.data.length})`}>
          <p className="n-grey">Turn one into a project and its messages move with it. There, bots can read files and remember things, and change files if you allow it.</p>
          <Rows>{older.data.map((chat) => <Row key={chat.source_thread_id} title={chat.title || "Shared chat"} sub={chat.phase === "eligible" ? count(chat.counts.messages, "message") : `Can't move yet: ${staysReason(chat.reason)}`}>
            {chat.phase === "eligible" ? <Button size="small" tone="line" busy={busy === chat.source_thread_id} onClick={() => void act(chat.source_thread_id, async () => { const made = await convertGroupToProject(spaceId, session, chat.source_thread_id); older.setData((now) => now?.filter((item) => item !== chat) ?? null); reloadProjects(); go(`shared-projects/${made.id}`); }, "It is a project now")}>Turn into a project</Button> : null}</Row>)}</Rows>
        </More> : null}
      </div>
    </>
  );
}
