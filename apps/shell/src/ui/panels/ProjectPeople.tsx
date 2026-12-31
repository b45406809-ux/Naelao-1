"use client";

import { t as st } from "@/lib/i18n/screens/panels-b";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { actOnSharedMembership, inviteToSharedProject, listSharedMembers, setSharedProjectFunding, type SharedMember, type SharedPreset } from "@/lib/api/shared-projects";
import { apiFetch } from "@/lib/api/core";
import { Button, Empty, Failed, Loading, Menu, PanelHead, Pill, Row, Rows, Segment, Select, Switch, useFeedback, useLoad } from "../kit";
import { useShell } from "../shell/ShellData";
import { BotFace, PersonFace, Problem, errorText, useAct, useNames } from "./people/parts";
import { ACCESS, PROJECT_ROLE, accessMeans, accessName, sortMembers, waitsForOwner } from "./people/words";
import type { PanelProps } from "./registry";

type Action = Parameters<typeof actOnSharedMembership>[4];

export default function ProjectPeople({ spaceId, session, project, small }: PanelProps) {
  const id = project?.id ?? "";
  const { reloadProjects, botById, go, me } = useShell();
  const { say, confirm } = useFeedback();
  const names = useNames({ spaceId, session });
  const list = useLoad(async () => id ? await listSharedMembers(spaceId, session, id) : { data: [] }, [spaceId, id]);
  const { busy, error, setError, act } = useAct();
  const [kind, setKind] = React.useState<"bot" | "human">("bot");
  const [who, setWho] = React.useState("");
  const [preset, setPreset] = React.useState<SharedPreset>("read_only");
  if (!project) return <Empty title={st("panelsB.ppl.open")} />;
  if (list.error && !list.data) return <><PanelHead title={st("panelsB.ppl.title")} /><Failed onRetry={() => void list.reload()}>{st("panelsB.ppl.listFail")}</Failed></>;
  if (!list.data) return <><PanelHead title={st("panelsB.ppl.title")} /><Loading /></>;

  const members = sortMembers(list.data.data), funded = Boolean(list.data.funding_bot_id);
  const mine = members.find((member) => member.principal_type === "human" && member.principal_id === session.endUserId);
  const manages = mine?.status === "active" && (mine.role === "owner" || mine.role === "admin");
  const nameOf = (member: SharedMember) => member.principal_type === "bot" ? names.bot(member.principal_id) : names.person(member.principal_id);
  const isMe = (member: SharedMember) => member.id === mine?.id;
  const setLead = (botId: string) => apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/shared-projects/${encodeURIComponent(id)}/lead`, { method: "PUT", session, body: JSON.stringify({ bot_id: botId }) });
  const refresh = async () => { await list.reload(); reloadProjects(); };
  const change = (member: SharedMember, action: Action, next?: SharedPreset) => actOnSharedMembership(spaceId, session, id, member.id, action, { revision: member.revision, ...(next ? { preset: next } : {}) });
  // The list is read again even after a refusal: most refusals mean it was out of date.
  const run = async (member: SharedMember, action: Action, done: string, next?: SharedPreset) => { await act(member.id, async () => { try { await change(member, action, next); } finally { await refresh(); } }, done); };
  const remove = (member: SharedMember) => confirm(isMe(member)
    ? { title: st("panelsB.ppl.leaveQ", { project: project.title }), text: st("panelsB.ppl.leaveText"), yes: st("panelsB.ppl.leave"), red: true, run: async () => { try { await change(member, "remove"); } catch (cause) { throw new Error(errorText(cause)); } reloadProjects(); say(t("t.leftProject")); go("shared-projects"); } }
    : { title: st("panelsB.ppl.removeQ", { name: nameOf(member) }), text: member.principal_type === "bot" ? st("panelsB.ppl.botStops") : st("panelsB.ppl.personLoses"), yes: st("panelsB.ppl.remove"), red: true, run: async () => { try { await change(member, "remove"); } catch (cause) { throw new Error(errorText(cause)); } finally { await refresh(); } say(t("t.memberRemoved", { name: nameOf(member) })); } });
  const offer = (member: SharedMember) => confirm({ title: st("panelsB.ppl.offerQ", { name: nameOf(member) }), text: st("panelsB.ppl.offerText"), yes: st("panelsB.ppl.offer"), run: async () => { try { await change(member, "offer-ownership"); } catch (cause) { throw new Error(errorText(cause)); } finally { await refresh(); } say(t("t.offerSent")); } });
  const invite = (event: React.FormEvent) => {
    event.preventDefault();
    if (!who) return;
    const name = kind === "bot" ? names.bot(who) : names.person(who), own = kind === "bot" && names.ownsBot(who);
    void act("invite", async () => {
      const made = await inviteToSharedProject(spaceId, session, id, { principal_type: kind, principal_id: who, ...(kind === "bot" ? { preset } : {}) }) as { id: string; revision: number };
      // You picked the access of your own bot a second ago; asking you to accept it again would be silly.
      try { if (own) await actOnSharedMembership(spaceId, session, id, made.id, "accept", { revision: made.revision }); } finally { setWho(""); await refresh(); }
    }, own ? st("panelsB.ppl.isIn", { name }) : st("panelsB.ppl.isInvited", { name }));
  };
  const there = (type: "human" | "bot", principal: string) => members.some((member) => member.principal_type === type && member.principal_id === principal);
  const free = kind === "bot" ? names.bots.filter((bot) => !there("bot", bot.id) && botById(bot.id)?.role !== "space").map((bot) => ({ id: bot.id, name: bot.owned_by_viewer ? bot.name : st("panelsB.ppl.someoneElses", { name: bot.name }) }))
    : names.people.filter((person) => person.status === "active" && !there("human", person.end_user_id)).map((person) => ({ id: person.end_user_id, name: names.person(person.end_user_id) }));
  const lead = members.find((member) => member.role === "lead" && member.status === "active");

  const sub = (member: SharedMember) => {
    if (member.owner_offered_at) return isMe(member) ? st("panelsB.ppl.youOffered") : st("panelsB.ppl.offeredWaiting");
    if (member.principal_type === "human") return member.status === "pending" ? st("panelsB.ppl.invitedWaiting") : isMe(member) && me?.display_name?.trim() ? st("panelsB.ppl.you") : null;
    const asked = st("panelsB.ppl.waitingFor", { access: accessName(member.requested_preset), who: names.ownsBot(member.principal_id) ? st("panelsB.ppl.whoYou") : st("panelsB.ppl.whoOwner") });
    if (member.status === "pending") return st("panelsB.ppl.askedFor", { asked });
    return waitsForOwner(member) ? st("panelsB.ppl.nowAsked", { access: accessName(member.accepted_preset), asked }) : accessMeans(member.accepted_preset);
  };
  const row = (member: SharedMember) => {
    const isBot = member.principal_type === "bot", ownBot = isBot && names.ownsBot(member.principal_id), name = nameOf(member);
    return (
      <Row key={member.id} lead={isBot ? <BotFace id={member.principal_id} name={name} /> : <PersonFace name={name} />} title={name} sub={sub(member)} onOpen={isBot && !small && botById(member.principal_id) ? () => go(`bots/${member.principal_id}`) : undefined}>
        {isMe(member) && member.owner_offered_at ? <Button size="small" tone="dark" busy={busy === member.id} onClick={() => void run(member, "accept-ownership", st("panelsB.ppl.yours"))}>{st("panelsB.ppl.takeOver")}</Button> : null}
        {ownBot && waitsForOwner(member) ? <Button size="small" tone="dark" busy={busy === member.id} onClick={() => void run(member, "accept", st("panelsB.ppl.isInWith", { name, access: accessName(member.requested_preset).toLowerCase() }))}>{st("panelsB.ppl.allow")}</Button> : null}
        {ownBot && member.status === "pending" ? <Button size="small" onClick={() => void run(member, "decline", st("panelsB.ppl.declined"))}>{st("panelsB.ppl.decline")}</Button> : null}
        {!isBot || member.role === "lead" ? <Pill>{PROJECT_ROLE[member.role]}</Pill> : null}
        {small ? null : <Menu label={st("panelsB.ppl.moreFor", { name })} items={[
          ...(isBot && manages ? ACCESS.filter((item) => item.value !== member.requested_preset).map((item) => ({ label: st("panelsB.ppl.changeTo", { access: item.label.toLowerCase() }), icon: "sliders" as const, onSelect: () => void run(member, "preset", ownBot ? st("panelsB.ppl.accessChanged") : st("panelsB.ppl.asked"), item.value) })) : []),
          isBot && manages && member.role !== "lead" && member.status === "active" && { label: st("panelsB.ppl.makeLead"), icon: "star" as const, onSelect: () => void act(member.id, async () => { await setLead(member.principal_id); await refresh(); }, st("panelsB.ppl.leadAnswers", { name })) },
          !isBot && mine?.role === "owner" && member.role !== "owner" && member.status === "active" && !member.owner_offered_at && { label: st("panelsB.ppl.offerProject"), icon: "people" as const, onSelect: () => offer(member) },
          member.role !== "owner" && (manages || isMe(member) || ownBot) && { label: isMe(member) ? st("panelsB.ppl.leaveProject") : member.status === "pending" ? st("panelsB.ppl.cancelInvite") : st("panelsB.ppl.remove"), icon: isMe(member) ? "signOut" as const : "trash" as const, bad: true, onSelect: () => remove(member) },
        ]} />}
      </Row>);
  };

  if (small) return <><PanelHead title={st("panelsB.ppl.title")} /><div style={{ marginTop: 8 }}><Rows>{members.slice(0, 5).map(row)}</Rows>{members.length > 5 ? <span className="n-small n-grey">{st("panelsB.ppl.more", { count: members.length - 5 })}</span> : null}</div></>;
  return (
    <>
      <PanelHead title={st("panelsB.ppl.title")} />
      <div className="n-stack" style={{ marginTop: 10 }}>
        <Problem>{error}</Problem>
        <Rows>{members.map(row)}</Rows>
        {manages && project.status !== "archived" ? <form onSubmit={invite} className="n-stack" style={{ marginTop: 6 }}>
          <div className="n-line"><h3 style={{ marginInlineEnd: "auto" }}>{st("panelsB.ppl.inviteTitle")}</h3><Segment label={st("panelsB.ppl.whoToInvite")} value={kind} onChange={(next) => { setKind(next); setWho(""); setError(""); }} options={[{ value: "bot", label: st("panelsB.ppl.aBot") }, { value: "human", label: st("panelsB.ppl.aPerson") }]} /></div>
          {!names.ready ? <Loading rows={1} /> : free.length === 0 ? <p className="n-grey">{kind === "bot" ? <>{st("panelsB.ppl.allBotsHere")} <button type="button" className="n-link" onClick={() => go("agents/new")}>{st("panelsB.ppl.hireAnother")}</button></> : <>{st("panelsB.ppl.allPeopleHere")} <button type="button" className="n-link" onClick={() => go("members")}>{st("panelsB.ppl.inviteToSpace")}</button></>}</p> : <>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
              <Select aria-label={kind === "bot" ? st("panelsB.ppl.bot") : st("panelsB.ppl.person")} value={who} onChange={(event) => setWho(event.target.value)}><option value="">{kind === "bot" ? st("panelsB.ppl.chooseBot") : st("panelsB.ppl.choosePerson")}</option>{free.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select>
              {kind === "bot" ? <Select aria-label={st("panelsB.ppl.mayDo")} value={preset} onChange={(event) => setPreset(event.target.value as SharedPreset)}>{ACCESS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</Select> : null}
            </div>
            <div className="n-line"><span className="n-grey" style={{ flex: "1 1 200px" }}>{kind === "bot" ? accessMeans(preset) : st("panelsB.ppl.theySee")}</span><Button type="submit" tone="dark" busy={busy === "invite"} disabled={!who}>{kind === "bot" && who && names.ownsBot(who) ? st("panelsB.ppl.add") : st("panelsB.ppl.invite")}</Button></div>
          </>}
        </form> : null}
        {manages && lead ? <Rows label={st("panelsB.ppl.credits")}><Row title={st("panelsB.ppl.letPay", { name: nameOf(lead) })} sub={st("panelsB.ppl.letPayText", { name: nameOf(lead) })}>
          <Switch label={st("panelsB.ppl.letPay", { name: nameOf(lead) })} on={funded} disabled={busy === "funding"} onChange={(on) => void act("funding", async () => { const next = await setSharedProjectFunding(spaceId, session, id, on); list.setData((now) => now && { ...now, funding_bot_id: next.funding_bot_id }); }, on ? st("panelsB.ppl.nowPays", { name: nameOf(lead) }) : st("panelsB.ppl.eachPays"))} />
        </Row></Rows> : null}
      </div>
    </>
  );
}
