"use client";

import { t as st } from "@/lib/i18n/screens/panels-b";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { actOnSharedMembership, convertGroupToProject, createSharedProject, deleteSharedProject, listConvertibleGroups, setSharedProjectArchived, type SharedInvitation, type SharedProject } from "@/lib/api/shared-projects";
import { ProjectTile } from "../avatar";
import { Button, Empty, Field, Input, Menu, More, PanelHead, Row, Rows, Segment, useFeedback, useLoad } from "../kit";
import { useShell } from "../shell/ShellData";
import { Problem, errorText, useAct } from "./people/parts";
import { accessMeans, accessName, staysReason } from "./people/words";
import type { PanelProps } from "./registry";
import { names, shortDate } from "./work/format";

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
      <Field label={st("panelsB.proj.nameQ")} hint={st("panelsB.proj.nameHint")}><Input autoFocus maxLength={80} placeholder={st("panelsB.proj.example")} value={title} onChange={(event) => { setTitle(event.target.value); key.current = ""; }} /></Field>
      <Problem>{error}</Problem>
      <div className="n-line"><Button type="submit" tone="dark" size="big" busy={busy === "new"} disabled={!title.trim()}>{st("panelsB.proj.create")}</Button><Button size="big" onClick={onClose}>{st("panelsB.proj.cancel")}</Button></div>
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
  const withBots = (project: SharedProject) => { const list = (project.bot_ids ?? []).map((id) => botById(id)?.name).filter((name): name is string => Boolean(name)); return list.length ? st("panelsB.proj.with", { names: names(list) }) : st("panelsB.proj.noBots"); };
  const answer = (invitation: SharedInvitation, action: "accept" | "decline") => void act(invitation.id, async () => {
    try { await actOnSharedMembership(spaceId, session, invitation.project_id, invitation.id, action, { revision: invitation.revision }); } finally { reloadProjects(); }
    if (action === "accept" && invitation.principal_type === "human") go(`shared-projects/${invitation.project_id}`);
  }, action === "accept" ? invitation.principal_type === "bot" ? invitation.bot_name ? st("panelsB.proj.botIsIn", { bot: invitation.bot_name, project: invitation.title }) : st("panelsB.proj.yourBotIsIn", { project: invitation.title }) : st("panelsB.proj.joined", { project: invitation.title }) : st("panelsB.proj.declined"));
  const archive = (project: SharedProject, on: boolean) => act(project.id, async () => { try { await setSharedProjectArchived(spaceId, session, project.id, on); } finally { reloadProjects(); } }, on ? st("panelsB.proj.putAwayDone", { project: project.title }) : st("panelsB.proj.back", { project: project.title }), on ? () => void archive(project, false) : undefined);
  const erase = (project: SharedProject) => confirm({ title: st("panelsB.proj.deleteQ", { project: project.title }), text: st("panelsB.proj.deleteText"), yes: st("panelsB.proj.delete"), red: true, run: async () => { try { await deleteSharedProject(spaceId, session, project.id); } catch (cause) { throw new Error(errorText(cause)); } finally { reloadProjects(); } say(t("t.deletedIn30", { name: project.title })); } });

  const invites = invitations.map((invitation) => {
    const isBot = invitation.principal_type === "bot", bot = invitation.bot_name ?? st("panelsB.proj.yourBot");
    return (
      <div key={invitation.id} className="n-soft" style={{ flexWrap: "wrap", padding: "12px 16px", borderRadius: 16 }}>
        <span style={{ flex: "1 1 200px", minWidth: 0 }}><strong>{invitation.title}</strong><br /><span className="n-grey n-small">{isBot ? st("panelsB.proj.wantsBot", { bot, access: accessName(invitation.requested_preset).toLowerCase(), means: accessMeans(invitation.requested_preset) }) : st("panelsB.proj.invited")}</span></span>
        {invitation.status === "pending" ? <Button size="small" onClick={() => answer(invitation, "decline")}>{st("panelsB.proj.decline")}</Button> : null}
        <Button size="small" tone="dark" busy={busy === invitation.id} onClick={() => answer(invitation, "accept")}>{isBot ? st("panelsB.proj.letIn", { bot }) : st("panelsB.proj.join")}</Button>
      </div>);
  });

  if (small) return (
    <><PanelHead title={st("panelsB.proj.title")} />
      <div style={{ marginTop: 8 }}>{invitations.length ? <Row title={st("panelsB.proj.invites", { count: invitations.length })} sub={st("panelsB.proj.waiting")} onOpen={() => go("shared-projects")} /> : null}
        {active.length ? <Rows>{active.slice(0, 5).map((project) => <Row key={project.id} lead={<ProjectTile id={project.id} size={28} />} title={project.title} sub={withBots(project)} onOpen={() => go(`shared-projects/${project.id}`)} />)}</Rows>
          : invitations.length ? null : <Empty title={st("panelsB.proj.none")}><Button tone="soft" size="small" icon="plus" onClick={() => go("shared-projects/new")}>{st("panelsB.proj.new")}</Button></Empty>}</div></>);

  return (
    <>
      <PanelHead title={st("panelsB.proj.title")}>
        {active.some((project) => !mine(project)) ? <Segment label={st("panelsB.proj.which")} value={tab} onChange={setTab} options={[{ value: "all", label: st("panelsB.proj.all") }, { value: "mine", label: st("panelsB.proj.mine") }, { value: "shared", label: st("panelsB.proj.sharedWithMe") }]} /> : null}
        {making ? null : <span className="n-actions"><Button tone="dark" icon="plus" onClick={() => go("shared-projects/new")}>{st("panelsB.proj.new")}</Button></span>}
      </PanelHead>
      <div className="n-stack" style={{ marginTop: 12 }}>
        <Problem>{error}</Problem>
        {making ? <NewProject spaceId={spaceId} session={session} onClose={() => go("shared-projects")} /> : null}
        {invites}
        {shown.length ? <div className="n-grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(240px, 100%), 1fr))" }}>{shown.map((project) => (
          <div key={project.id} className="n-tilebtn" style={{ minHeight: 118, position: "relative" }}>
            <span className="n-line" style={{ flexWrap: "nowrap" }}><ProjectTile id={project.id} size={32} />
              <button type="button" className="n-row-title" style={{ flex: 1, minWidth: 0, fontSize: 15 }} onClick={() => go(`shared-projects/${project.id}`)}>{project.title}<span aria-hidden="true" style={{ position: "absolute", inset: 0 }} /></button>
              {mine(project) ? <span style={{ position: "relative", zIndex: 1 }}><Menu label={st("panelsB.proj.moreFor", { name: project.title })} items={[{ label: st("panelsB.proj.putAway"), icon: "folder", onSelect: () => void archive(project, true) }]} /></span> : null}</span>
            <span className="n-grey">{withBots(project)}</span>
            <span className="n-grey n-small" style={{ marginTop: "auto" }}>{mine(project) ? st("panelsB.proj.yoursSince", { date: shortDate(project.created_at) }) : st("panelsB.proj.sharedSince", { date: shortDate(project.created_at) })}</span>
          </div>))}</div>
          : making || invites.length ? null : <Empty title={active.length ? st("panelsB.proj.nothing") : st("panelsB.proj.none")}><span>{st("panelsB.proj.what")}</span>{active.length ? null : <Button tone="soft" icon="plus" onClick={() => go("shared-projects/new")}>{st("panelsB.proj.new")}</Button>}</Empty>}
        {away.length ? <More title={st("panelsB.proj.putAwayCount", { count: away.length })}><Rows>{away.map((project) => <Row key={project.id} lead={<ProjectTile id={project.id} size={28} />} title={project.title} sub={project.deletes_after ? st("panelsB.proj.willDelete", { date: shortDate(project.deletes_after) }) : null}>
          {mine(project) ? <><Button size="small" busy={busy === project.id} onClick={() => void archive(project, false)}>{st("panelsB.proj.restore")}</Button>{project.deletes_after ? null : <Button size="small" onClick={() => erase(project)}>{st("panelsB.proj.delete")}</Button>}</> : null}</Row>)}</Rows></More> : null}
        {older.data?.length ? <More title={st("panelsB.proj.older", { count: older.data.length })}>
          <p className="n-grey">{st("panelsB.proj.olderText")}</p>
          <Rows>{older.data.map((chat) => <Row key={chat.source_thread_id} title={chat.title || st("panelsB.proj.sharedChat")} sub={chat.phase === "eligible" ? st("panelsB.proj.messages", { count: chat.counts.messages }) : st("panelsB.proj.cantMove", { reason: staysReason(chat.reason) })}>
            {chat.phase === "eligible" ? <Button size="small" tone="line" busy={busy === chat.source_thread_id} onClick={() => void act(chat.source_thread_id, async () => { const made = await convertGroupToProject(spaceId, session, chat.source_thread_id); older.setData((now) => now?.filter((item) => item !== chat) ?? null); reloadProjects(); go(`shared-projects/${made.id}`); }, st("panelsB.proj.itIsNow"))}>{st("panelsB.proj.turn")}</Button> : null}</Row>)}</Rows>
        </More> : null}
      </div>
    </>
  );
}
