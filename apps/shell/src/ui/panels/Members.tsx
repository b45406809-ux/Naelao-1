"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { createSpaceMemberInvitation, listSpaceBusinessRoleOptions, listSpaceBusinessRoleReviews, listSpaceMemberInvitations, listSpaceMembers, removeSpaceMember, revokeSpaceMemberInvitation, suspendSpaceMember, updateSpaceMemberRole, type SpaceMember } from "@/lib/api";
import { memberActionsFor } from "@/lib/member-actions";
import { MEMBER_PAGE_SIZE, pageOfMembers } from "@/lib/member-page";
import { MEMBER_ROLE_LABEL, assignableRoles, memberRoleErrorText } from "@/lib/member-roles";
import { roleAtLeast } from "@/lib/roles";
import { Icon } from "../icons";
import { Button, Failed, Field, Input, Loading, Menu, Note, PanelHead, Pill, Row, Rows, SearchField, Segment, useFeedback, useLoad } from "../kit";
import { useShell } from "../shell/ShellData";
import { JobGuides, JobSelect, MyJob, jobFields } from "./people/JobGuides";
import { PersonFace, Problem, statusOf, useAct, useNames } from "./people/parts";
import type { PanelProps } from "./registry";
import { shortDate } from "./work/format";

const MEANS = { viewer: "Can look around, not change things.", member: "Can chat with their own bots and see shared projects.", admin: "Can also manage people, bots and settings." } as const;
type InviteRole = keyof typeof MEANS;
const roleText = (cause: unknown) => typeof cause === "object" && cause && "errorCode" in cause && cause.errorCode ? memberRoleErrorText(String(cause.errorCode)) : "That didn't work. Try again.";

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
  const nameOf = (member: SpaceMember) => (isMe(member) ? me?.display_name?.trim() : "") || member.display_name?.trim() || member.email?.trim() || (isMe(member) ? "You" : "A member");
  const patch = (id: string, next: Partial<SpaceMember>) => list.setData((now) => now?.map((item) => item.end_user_id === id ? { ...item, ...next } : item) ?? null);
  const setMemberRole = async (member: SpaceMember, next: SpaceMember["role"], undo = true) => {
    const before = member.role;
    patch(member.end_user_id, { role: next });
    try { await updateSpaceMemberRole(spaceId, member.end_user_id, next, session); say(t("t.roleNow", { name: nameOf(member), role: MEMBER_ROLE_LABEL[next].toLowerCase() }), undo ? () => void setMemberRole({ ...member, role: next }, before, false) : undefined); }
    catch (cause) { patch(member.end_user_id, { role: before }); say(roleText(cause)); }
  };
  const changeRole = (member: SpaceMember, next: SpaceMember["role"]) => next === "owner" || member.role === "owner" || isMe(member)
    ? confirm({ title: next === "owner" ? `Make ${nameOf(member)} an owner?` : isMe(member) ? "Lower your own role?" : `Change ${nameOf(member)} to ${MEMBER_ROLE_LABEL[next].toLowerCase()}?`, text: next === "owner" ? "Owners can do everything, including the plan, other owners and deleting the Space." : "Only an owner can give it back.", yes: "Change", run: () => setMemberRole(member, next, false) })
    : void setMemberRole(member, next);
  const leaveOut = (member: SpaceMember, forGood: boolean) => confirm({
    title: `${forGood ? "Remove" : "Suspend"} ${nameOf(member)}?`, yes: forGood ? "Remove" : "Suspend", red: true,
    text: forGood ? "They can't open this Space any more. You can invite them again later." : "They keep their place but can't get in. To let them back, remove them and send a new invite.",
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
      <Row key={member.end_user_id} lead={<PersonFace name={name} />} title={name} sub={[isMe(member) && name !== "You" ? "You" : null, member.email && member.email !== name ? member.email : null, suspended ? "Suspended, can't get in" : `joined ${shortDate(member.joined_at)}`].filter(Boolean).join(", ")}>
        <Pill tone={suspended ? "red" : undefined}>{suspended ? "Suspended" : MEMBER_ROLE_LABEL[member.role] ?? "Viewer"}</Pill>
        {small ? null : <Menu label={`More for ${name}`} items={[
          ...roles.map((next) => ({ label: `Make ${next === "member" ? "member" : `an ${next}`}`, icon: "people" as const, onSelect: () => changeRole(member, next) })),
          may.canSuspend && { label: "Suspend", icon: "pause", bad: true, onSelect: () => leaveOut(member, false) },
          may.canRemove && { label: "Remove", icon: "trash", bad: true, onSelect: () => leaveOut(member, true) },
        ]} />}
      </Row>);
  };

  const seats = plan?.usage?.seats, places = seats && seats.allowed > 0 ? <span className="n-grey n-push">{seats.used} of {seats.allowed} places used</span> : null;
  if (small) return <><PanelHead title="Members" />{list.error ? <Failed onRetry={() => void list.reload()}>The list did not load.</Failed> : !list.data ? <Loading /> : <div style={{ marginTop: 8 }}><Rows>{members.slice(0, 5).map(row)}</Rows>{members.length > 5 ? <span className="n-small n-grey">{members.length - 5} more</span> : null}</div>}</>;

  const shown = pageOfMembers(members, { query, page });
  const send = (event: React.FormEvent) => {
    event.preventDefault();
    void act("invite", async () => {
      const made = await createSpaceMemberInvitation(spaceId, session, { email: email.trim(), role, ...(jobFields(job) ?? {}) });
      setEmail(""); setJob("");
      await invites.reload();
      if (made.delivery === "failed") throw new Error("The invite was made, but its email could not be sent. Cancel it, check the address and try again.");
      say(made.delivery === "queued" ? t("t.inviteQueued") : t("t.inviteSent"));
    });
  };
  return (
    <>
      <PanelHead title="Members">{places}</PanelHead>
      <div className="n-stack" style={{ marginTop: 12 }}>
        {members.length > 8 ? <SearchField value={query} onChange={(next) => { setQuery(next); setPage(0); }} placeholder="Find someone" /> : null}
        {list.error ? <Failed onRetry={() => void list.reload()}>The list did not load.</Failed> : !list.data ? <Loading /> : <Rows>{shown.items.map(row)}
          {!query && page === 0 ? invites.data?.open.map((item) => (
            <Row key={item.id} lead={<span className="n-letter" aria-hidden="true" style={{ width: 30, height: 30, background: "var(--soft)", color: "var(--grey)" }}><Icon name="mail" /></span>} title={`Invited as ${item.role}`} sub={`Sent ${shortDate(item.created_at)}, works until ${shortDate(item.expires_at)}`}>
              <Button size="small" busy={busy === item.id} onClick={() => void act(item.id, async () => { try { await revokeSpaceMemberInvitation(spaceId, session, item.id); } finally { await invites.reload(); } }, "Invite cancelled")}>Cancel</Button>
            </Row>)) : null}
          {query && !shown.total ? <p className="n-grey" style={{ padding: "12px 0" }}>Nobody here is called that.</p> : null}</Rows>}
        {shown.pageCount > 1 ? <div className="n-line"><span className="n-grey">{shown.page * MEMBER_PAGE_SIZE + 1} to {shown.page * MEMBER_PAGE_SIZE + shown.items.length} of {shown.total}</span><span className="n-push" /><Button size="small" disabled={shown.page === 0} onClick={() => setPage(shown.page - 1)}>Back</Button><Button size="small" disabled={shown.page + 1 >= shown.pageCount} onClick={() => setPage(shown.page + 1)}>Next</Button></div> : null}
        {!manage ? <MyJob spaceId={spaceId} session={session} />
          : invites.error ? <Failed onRetry={() => void invites.reload()}>The open invites did not load.</Failed>
            : invites.data?.blocked ? <Note tone="warn"><strong>Confirm your email to invite people.</strong> We sent you a link when you signed up. <a className="n-link" href={href("verify-email")}>Send it again</a></Note>
              : invites.data ? <form onSubmit={send} className="n-stack" style={{ marginTop: 6 }}>
                <div className="n-line"><h3 style={{ marginInlineEnd: "auto" }}>Invite someone</h3><Segment label="Role" value={role} onChange={setRole} options={[{ value: "member" as const, label: "Member" }, { value: "viewer" as const, label: "Viewer" }, ...(myRole === "owner" ? [{ value: "admin" as const, label: "Admin" }] : [])]} /></div>
                <Field label="Email" hint={`${MEANS[role]} The link works for 7 days, for this address only.`}><Input type="email" autoComplete="off" required maxLength={320} placeholder="name@company.com" value={email} onChange={(event) => setEmail(event.target.value)} /></Field>
                {jobs.data?.options.length ? <Field label="Job, if you like" hint="They see the first steps for it. It gives no extra access."><JobSelect jobs={jobs.data.options} value={job} onChange={setJob} empty="No job" /></Field> : null}
                <Problem>{error}</Problem>
                <div><Button type="submit" tone="dark" busy={busy === "invite"} disabled={!email.trim()}>Send invite</Button></div>
              </form> : null}
        {jobs.data ? <JobGuides spaceId={spaceId} session={session} jobs={jobs.data.options} reviews={jobs.data.reviews} members={members} nameOf={person} onChange={jobs.reload} /> : null}
        <p className="n-grey n-small">Admins can pause any bot and take it out of a project. Nobody can read someone else&apos;s private chats. <button type="button" className="n-link" onClick={() => go("shared-projects")}>Share a project instead</button></p>
      </div>
    </>
  );
}
