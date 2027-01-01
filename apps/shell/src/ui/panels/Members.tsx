"use client";

import { t as st } from "@/lib/i18n/screens/panels-b";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { createSpaceMemberInvitation, listSpaceBusinessRoleOptions, listSpaceBusinessRoleReviews, listSpaceMemberInvitations, listSpaceMembers, removeSpaceMember, revokeSpaceMemberInvitation, suspendSpaceMember, updateSpaceMemberRole, type SpaceMember } from "@/lib/api";
import { memberActionsFor } from "@/lib/member-actions";
import { MEMBER_PAGE_SIZE, pageOfMembers } from "@/lib/member-page";
import { assignableRoles, memberRoleErrorText } from "@/lib/member-roles";
import { roleAtLeast } from "@/lib/roles";
import { Icon } from "../icons";
import { Button, Failed, Field, Input, Loading, Menu, Note, PanelHead, Pill, Row, Rows, SearchField, Segment, useFeedback, useLoad } from "../kit";
import { useShell } from "../shell/ShellData";
import { JobGuides, JobSelect, MyJob, jobFields } from "./people/JobGuides";
import { PersonFace, Problem, statusOf, useAct, useNames } from "./people/parts";
import type { PanelProps } from "./registry";
import { shortDate } from "./work/format";

const means = (role: InviteRole) => role === "viewer" ? st("panelsB.mem.means.viewer") : role === "member" ? st("panelsB.mem.means.member") : st("panelsB.mem.means.admin");
type InviteRole = "viewer" | "member" | "admin";
const roleName = (role: string) => role === "owner" ? st("panelsB.mem.role.owner") : role === "admin" ? st("panelsB.mem.role.admin") : role === "member" ? st("panelsB.mem.role.member") : st("panelsB.mem.role.viewer");
const roleText = (cause: unknown) => typeof cause === "object" && cause && "errorCode" in cause && cause.errorCode ? memberRoleErrorText(String(cause.errorCode)) : st("panelsB.mem.failed");

export default function Members({ spaceId, session, small }: PanelProps) {
  const { space, me, plan, go, href } = useShell();
  const { say, confirm } = useFeedback();
  const { busy, error, act } = useAct();
  const { person } = useNames({ spaceId, session });
  const myRole = space?.role, manage = roleAtLeast(myRole, "admin");
  const list = useLoad(() => listSpaceMembers(spaceId, session), [spaceId]);
  const invites = useLoad(async () => {
    if (!manage || small) return { open: [], blocked: false };
    try { return { open: (await listSpaceMemberInvitations(spaceId, session)).filter((item) => item.status === "pending" && Date.parse(item.expires_at) > Date.now()), blocked: false }; }
    // An owner is refused only while their own email address is not confirmed.
    catch (cause) { if (statusOf(cause) === 403) return { open: [], blocked: true }; throw cause; }
  }, [spaceId, manage, small]);
  const jobs = useLoad(async () => {
    if (!manage || small) return { options: [], reviews: [] };
    const [options, reviews] = await Promise.all([listSpaceBusinessRoleOptions(spaceId, session).then((next) => next.blueprints).catch(() => []), listSpaceBusinessRoleReviews(spaceId, session).catch(() => [])]);
    return { options: options.filter((item) => item.roles.length), reviews };
  }, [spaceId, manage, small]);
  const [query, setQuery] = React.useState(""), [page, setPage] = React.useState(0);
  const [email, setEmail] = React.useState(""), [role, setRole] = React.useState<InviteRole>("member"), [job, setJob] = React.useState("");

  const members = list.data ?? [], owners = members.filter((member) => member.role === "owner" && (!member.status || member.status === "active")).length;
  const isMe = (member: SpaceMember) => member.end_user_id === session.endUserId;
  const nameOf = (member: SpaceMember) => (isMe(member) ? me?.display_name?.trim() : "") || member.display_name?.trim() || member.email?.trim() || (isMe(member) ? st("panelsB.mem.you") : st("panelsB.mem.aMember"));
  const patch = (id: string, next: Partial<SpaceMember>) => list.setData((now) => now?.map((item) => item.end_user_id === id ? { ...item, ...next } : item) ?? null);
  const setMemberRole = async (member: SpaceMember, next: SpaceMember["role"], undo = true) => {
    const before = member.role;
    patch(member.end_user_id, { role: next });
    try { await updateSpaceMemberRole(spaceId, member.end_user_id, next, session); say(t("t.roleNow", { name: nameOf(member), role: roleName(next).toLowerCase() }), undo ? () => void setMemberRole({ ...member, role: next }, before, false) : undefined); }
    catch (cause) { patch(member.end_user_id, { role: before }); say(roleText(cause)); }
  };
  const changeRole = (member: SpaceMember, next: SpaceMember["role"]) => next === "owner" || member.role === "owner" || isMe(member)
    ? confirm({ title: next === "owner" ? st("panelsB.mem.makeOwnerQ", { name: nameOf(member) }) : isMe(member) ? st("panelsB.mem.lowerQ") : st("panelsB.mem.changeQ", { name: nameOf(member), role: roleName(next).toLowerCase() }), text: next === "owner" ? st("panelsB.mem.ownersAll") : st("panelsB.mem.onlyOwnerBack"), yes: st("panelsB.mem.change"), run: () => setMemberRole(member, next, false) })
    : void setMemberRole(member, next);
  const leaveOut = (member: SpaceMember, forGood: boolean) => confirm({
    title: forGood ? st("panelsB.mem.removeQ", { name: nameOf(member) }) : st("panelsB.mem.suspendQ", { name: nameOf(member) }), yes: forGood ? st("panelsB.mem.remove") : st("panelsB.mem.suspend"), red: true,
    text: forGood ? st("panelsB.mem.removeText") : st("panelsB.mem.suspendText"),
    run: async () => {
      try { await (forGood ? removeSpaceMember : suspendSpaceMember)(spaceId, member.end_user_id, session); } catch (cause) { throw new Error(roleText(cause)); }
      if (forGood) list.setData((now) => now?.filter((item) => item.end_user_id !== member.end_user_id) ?? null); else patch(member.end_user_id, { status: "suspended" });
      say(t(forGood ? "t.memberRemoved" : "t.memberSuspended", { name: nameOf(member) }));
    },
  });
  const row = (member: SpaceMember) => {
    const suspended = member.status === "suspended", base = { actorId: session.endUserId, actorRole: myRole, targetId: member.end_user_id, targetRole: member.role, activeOwnerCount: owners };
    const may = memberActionsFor({ ...base, targetSuspended: suspended }), roles = suspended ? [] : assignableRoles(base).filter((next) => next !== member.role), name = nameOf(member);
    return (
      <Row key={member.end_user_id} lead={<PersonFace name={name} />} title={name} sub={[isMe(member) && name !== st("panelsB.mem.you") ? st("panelsB.mem.you") : null, member.email && member.email !== name ? member.email : null, suspended ? st("panelsB.mem.suspendedNoEntry") : st("panelsB.mem.joined", { date: shortDate(member.joined_at) })].filter(Boolean).join(", ")}>
        <Pill tone={suspended ? "red" : undefined}>{suspended ? st("panelsB.mem.suspended") : roleName(member.role)}</Pill>
        {small ? null : <Menu label={st("panelsB.mem.moreFor", { name })} items={[
          ...roles.map((next) => ({ label: next === "member" ? st("panelsB.mem.makeMember") : next === "admin" ? st("panelsB.mem.makeAdmin") : next === "owner" ? st("panelsB.mem.makeOwner") : st("panelsB.mem.makeViewer"), icon: "people" as const, onSelect: () => changeRole(member, next) })),
          may.canSuspend && { label: st("panelsB.mem.suspend"), icon: "pause", bad: true, onSelect: () => leaveOut(member, false) },
          may.canRemove && { label: st("panelsB.mem.remove"), icon: "trash", bad: true, onSelect: () => leaveOut(member, true) },
        ]} />}
      </Row>);
  };

  const seats = plan?.usage?.seats, places = seats && seats.allowed > 0 ? <span className="n-grey n-push">{st("panelsB.mem.seats", { used: seats.used, allowed: seats.allowed })}</span> : null;
  if (small) return <><PanelHead title={st("panelsB.mem.title")} />{list.error ? <Failed onRetry={() => void list.reload()}>{st("panelsB.mem.listFail")}</Failed> : !list.data ? <Loading /> : <div style={{ marginTop: 8 }}><Rows>{members.slice(0, 5).map(row)}</Rows>{members.length > 5 ? <span className="n-small n-grey">{st("panelsB.mem.more", { count: members.length - 5 })}</span> : null}</div>}</>;

  const shown = pageOfMembers(members, { query, page });
  const send = (event: React.FormEvent) => {
    event.preventDefault();
    void act("invite", async () => {
      const made = await createSpaceMemberInvitation(spaceId, session, { email: email.trim(), role, ...(jobFields(job) ?? {}) });
      setEmail(""); setJob("");
      await invites.reload();
      if (made.delivery === "failed") throw new Error(st("panelsB.mem.emailFailed"));
      say(made.delivery === "queued" ? t("t.inviteQueued") : t("t.inviteSent"));
    });
  };
  return (
    <>
      <PanelHead title={st("panelsB.mem.title")}>{places}</PanelHead>
      <div className="n-stack" style={{ marginTop: 12 }}>
        {members.length > 8 ? <SearchField value={query} onChange={(next) => { setQuery(next); setPage(0); }} placeholder={st("panelsB.mem.findSomeone")} /> : null}
        {list.error ? <Failed onRetry={() => void list.reload()}>{st("panelsB.mem.listFail")}</Failed> : !list.data ? <Loading /> : <Rows>{shown.items.map(row)}
          {!query && page === 0 ? invites.data?.open.map((item) => (
            <Row key={item.id} lead={<span className="n-letter" aria-hidden="true" style={{ width: 30, height: 30, background: "var(--soft)", color: "var(--grey)" }}><Icon name="mail" /></span>} title={st("panelsB.mem.invitedAs", { role: roleName(item.role) })} sub={st("panelsB.mem.inviteDates", { sent: shortDate(item.created_at), until: shortDate(item.expires_at) })}>
              <Button size="small" busy={busy === item.id} onClick={() => void act(item.id, async () => { try { await revokeSpaceMemberInvitation(spaceId, session, item.id); } finally { await invites.reload(); } }, st("panelsB.mem.inviteCancelled"))}>{st("panelsB.mem.cancel")}</Button>
            </Row>)) : null}
          {query && !shown.total ? <p className="n-grey" style={{ padding: "12px 0" }}>{st("panelsB.mem.nobody")}</p> : null}</Rows>}
        {shown.pageCount > 1 ? <div className="n-line"><span className="n-grey">{st("panelsB.mem.range", { from: shown.page * MEMBER_PAGE_SIZE + 1, to: shown.page * MEMBER_PAGE_SIZE + shown.items.length, total: shown.total })}</span><span className="n-push" /><Button size="small" disabled={shown.page === 0} onClick={() => setPage(shown.page - 1)}>{st("panelsB.mem.back")}</Button><Button size="small" disabled={shown.page + 1 >= shown.pageCount} onClick={() => setPage(shown.page + 1)}>{st("panelsB.mem.next")}</Button></div> : null}
        {!manage ? <MyJob spaceId={spaceId} session={session} />
          : invites.error ? <Failed onRetry={() => void invites.reload()}>{st("panelsB.mem.invitesFail")}</Failed>
            : invites.data?.blocked ? <Note tone="warn"><strong>{st("panelsB.mem.confirmEmail")}</strong> {st("panelsB.mem.sentLink")} <a className="n-link" href={href("verify-email")}>{st("panelsB.mem.sendAgain")}</a></Note>
              : invites.data ? <form onSubmit={send} className="n-stack" style={{ marginTop: 6 }}>
                <div className="n-line"><h3 style={{ marginInlineEnd: "auto" }}>{st("panelsB.mem.inviteSomeone")}</h3><Segment label={st("panelsB.mem.roleLabel")} value={role} onChange={setRole} options={[{ value: "member" as const, label: st("panelsB.mem.role.member") }, { value: "viewer" as const, label: st("panelsB.mem.role.viewer") }, ...(myRole === "owner" ? [{ value: "admin" as const, label: st("panelsB.mem.role.admin") }] : [])]} /></div>
                <Field label={st("panelsB.mem.email")} hint={st("panelsB.mem.linkHint", { means: means(role) })}><Input type="email" autoComplete="off" required maxLength={320} placeholder="name@company.com" value={email} onChange={(event) => setEmail(event.target.value)} /></Field>
                {jobs.data?.options.length ? <Field label={st("panelsB.mem.job")} hint={st("panelsB.mem.jobHint")}><JobSelect jobs={jobs.data.options} value={job} onChange={setJob} empty={st("panelsB.mem.noJob")} /></Field> : null}
                <Problem>{error}</Problem>
                <div><Button type="submit" tone="dark" busy={busy === "invite"} disabled={!email.trim()}>{st("panelsB.mem.sendInvite")}</Button></div>
              </form> : null}
        {jobs.data ? <JobGuides spaceId={spaceId} session={session} jobs={jobs.data.options} reviews={jobs.data.reviews} members={members} nameOf={person} onChange={jobs.reload} /> : null}
        <p className="n-grey n-small">{st("panelsB.mem.adminsPause")} <button type="button" className="n-link" onClick={() => go("shared-projects")}>{st("panelsB.mem.shareInstead")}</button></p>
      </div>
    </>
  );
}
