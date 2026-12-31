"use client";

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
  const { reloadProjects, botById, go } = useShell();
  const { say, confirm } = useFeedback();
  const names = useNames({ spaceId, session });
  const list = useLoad(async () => id ? await listSharedMembers(spaceId, session, id) : { data: [] }, [spaceId, id]);
  const { busy, error, setError, act } = useAct();
  const [kind, setKind] = React.useState<"bot" | "human">("bot");
  const [who, setWho] = React.useState("");
  const [preset, setPreset] = React.useState<SharedPreset>("read_only");
  if (!project) return <Empty title="Open a project to see who is in it" />;
  if (list.error && !list.data) return <><PanelHead title="People" /><Failed onRetry={() => void list.reload()}>The list did not load.</Failed></>;
  if (!list.data) return <><PanelHead title="People" /><Loading /></>;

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
    ? { title: `Leave ${project.title}?`, text: "You lose its chat, files and tasks until someone invites you again.", yes: "Leave", red: true, run: async () => { try { await change(member, "remove"); } catch (cause) { throw new Error(errorText(cause)); } reloadProjects(); say(t("t.leftProject")); go("shared-projects"); } }
    : { title: `Remove ${nameOf(member)}?`, text: member.principal_type === "bot" ? "It stops answering here. The files it made stay." : "They lose the project's chat, files and tasks.", yes: "Remove", red: true, run: async () => { try { await change(member, "remove"); } catch (cause) { throw new Error(errorText(cause)); } finally { await refresh(); } say(t("t.memberRemoved", { name: nameOf(member) })); } });
  const offer = (member: SharedMember) => confirm({ title: `Offer this project to ${nameOf(member)}?`, text: "If they accept, they own it and you become an admin. Nothing changes until then.", yes: "Offer", run: async () => { try { await change(member, "offer-ownership"); } catch (cause) { throw new Error(errorText(cause)); } finally { await refresh(); } say(t("t.offerSent")); } });
  const invite = (event: React.FormEvent) => {
    event.preventDefault();
    if (!who) return;
    const name = kind === "bot" ? names.bot(who) : names.person(who), own = kind === "bot" && names.ownsBot(who);
    void act("invite", async () => {
      const made = await inviteToSharedProject(spaceId, session, id, { principal_type: kind, principal_id: who, ...(kind === "bot" ? { preset } : {}) }) as { id: string; revision: number };
      // You picked the access of your own bot a second ago; asking you to accept it again would be silly.
      try { if (own) await actOnSharedMembership(spaceId, session, id, made.id, "accept", { revision: made.revision }); } finally { setWho(""); await refresh(); }
    }, own ? `${name} is in the project` : `${name} is invited`);
  };
  const there = (type: "human" | "bot", principal: string) => members.some((member) => member.principal_type === type && member.principal_id === principal);
  const free = kind === "bot" ? names.bots.filter((bot) => !there("bot", bot.id) && botById(bot.id)?.role !== "space").map((bot) => ({ id: bot.id, name: bot.owned_by_viewer ? bot.name : `${bot.name} (someone else's)` }))
    : names.people.filter((person) => person.status === "active" && !there("human", person.end_user_id)).map((person) => ({ id: person.end_user_id, name: names.person(person.end_user_id) }));
  const lead = members.find((member) => member.role === "lead" && member.status === "active");

  const sub = (member: SharedMember) => {
    if (member.owner_offered_at) return isMe(member) ? "You are offered this project" : "Offered the project, not answered yet";
    if (member.principal_type === "human") return member.status === "pending" ? "Invited, not answered yet" : isMe(member) && nameOf(member) !== "You" ? "You" : null;
    const asked = `${accessName(member.requested_preset)}, waiting for ${names.ownsBot(member.principal_id) ? "you" : "its owner"}`;
    if (member.status === "pending") return `Asked for: ${asked}`;
    return waitsForOwner(member) ? `${accessName(member.accepted_preset)} now. Asked for: ${asked}` : accessMeans(member.accepted_preset);
  };
  const row = (member: SharedMember) => {
    const isBot = member.principal_type === "bot", ownBot = isBot && names.ownsBot(member.principal_id), name = nameOf(member);
    return (
      <Row key={member.id} lead={isBot ? <BotFace id={member.principal_id} name={name} /> : <PersonFace name={name} />} title={name} sub={sub(member)} onOpen={isBot && !small && botById(member.principal_id) ? () => go(`bots/${member.principal_id}`) : undefined}>
        {isMe(member) && member.owner_offered_at ? <Button size="small" tone="dark" busy={busy === member.id} onClick={() => void run(member, "accept-ownership", "The project is yours")}>Take it over</Button> : null}
        {ownBot && waitsForOwner(member) ? <Button size="small" tone="dark" busy={busy === member.id} onClick={() => void run(member, "accept", `${name} is in with ${accessName(member.requested_preset).toLowerCase()}`)}>Allow</Button> : null}
        {ownBot && member.status === "pending" ? <Button size="small" onClick={() => void run(member, "decline", "Declined")}>Decline</Button> : null}
        {!isBot || member.role === "lead" ? <Pill>{PROJECT_ROLE[member.role]}</Pill> : null}
        {small ? null : <Menu label={`More for ${name}`} items={[
          ...(isBot && manages ? ACCESS.filter((item) => item.value !== member.requested_preset).map((item) => ({ label: `Change to ${item.label.toLowerCase()}`, icon: "sliders" as const, onSelect: () => void run(member, "preset", ownBot ? "Access changed" : "Asked. More access needs its owner's yes.", item.value) })) : []),
          isBot && manages && member.role !== "lead" && member.status === "active" && { label: "Make it the lead", icon: "star" as const, onSelect: () => void act(member.id, async () => { await setLead(member.principal_id); await refresh(); }, `${name} answers when nobody is mentioned`) },
          !isBot && mine?.role === "owner" && member.role !== "owner" && member.status === "active" && !member.owner_offered_at && { label: "Offer the project", icon: "people" as const, onSelect: () => offer(member) },
          member.role !== "owner" && (manages || isMe(member) || ownBot) && { label: isMe(member) ? "Leave project" : member.status === "pending" ? "Cancel invite" : "Remove", icon: isMe(member) ? "signOut" as const : "trash" as const, bad: true, onSelect: () => remove(member) },
        ]} />}
      </Row>);
  };

  if (small) return <><PanelHead title="People" /><div style={{ marginTop: 8 }}><Rows>{members.slice(0, 5).map(row)}</Rows>{members.length > 5 ? <span className="n-small n-grey">{members.length - 5} more</span> : null}</div></>;
  return (
    <>
      <PanelHead title="People" />
      <div className="n-stack" style={{ marginTop: 10 }}>
        <Problem>{error}</Problem>
        <Rows>{members.map(row)}</Rows>
        {manages && project.status !== "archived" ? <form onSubmit={invite} className="n-stack" style={{ marginTop: 6 }}>
          <div className="n-line"><h3 style={{ marginInlineEnd: "auto" }}>Invite</h3><Segment label="Who to invite" value={kind} onChange={(next) => { setKind(next); setWho(""); setError(""); }} options={[{ value: "bot", label: "A bot" }, { value: "human", label: "A person" }]} /></div>
          {!names.ready ? <Loading rows={1} /> : free.length === 0 ? <p className="n-grey">{kind === "bot" ? <>Every bot is already here. <button type="button" className="n-link" onClick={() => go("agents/new")}>Hire another</button></> : <>Everyone in this Space is already here. <button type="button" className="n-link" onClick={() => go("members")}>Invite someone to the Space first</button></>}</p> : <>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
              <Select aria-label={kind === "bot" ? "Bot" : "Person"} value={who} onChange={(event) => setWho(event.target.value)}><option value="">{kind === "bot" ? "Choose a bot" : "Choose a person"}</option>{free.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select>
              {kind === "bot" ? <Select aria-label="What it may do" value={preset} onChange={(event) => setPreset(event.target.value as SharedPreset)}>{ACCESS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</Select> : null}
            </div>
            <div className="n-line"><span className="n-grey" style={{ flex: "1 1 200px" }}>{kind === "bot" ? accessMeans(preset) : "They see this project's chat, files and tasks."}</span><Button type="submit" tone="dark" busy={busy === "invite"} disabled={!who}>{kind === "bot" && who && names.ownsBot(who) ? "Add" : "Invite"}</Button></div>
          </>}
        </form> : null}
        {manages && lead ? <Rows label="Credits"><Row title={`Let ${nameOf(lead)} pay for everyone's bots`} sub={`Other people's bots then count against ${nameOf(lead)}'s daily limit. Only the owner of ${nameOf(lead)} can turn this on.`}>
          <Switch label={`Let ${nameOf(lead)} pay for everyone's bots`} on={funded} disabled={busy === "funding"} onChange={(on) => void act("funding", async () => { const next = await setSharedProjectFunding(spaceId, session, id, on); list.setData((now) => now && { ...now, funding_bot_id: next.funding_bot_id }); }, on ? `${nameOf(lead)} now pays here` : "Each bot pays for itself")} />
        </Row></Rows> : null}
      </div>
    </>
  );
}
