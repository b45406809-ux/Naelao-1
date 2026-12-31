"use client";

// Job guides: a template can describe the jobs people have (a name, first steps). They are advice, never access.

import { t } from "@/lib/i18n/screens/people";
import * as React from "react";
import { createSpaceBusinessRoleReview, listMySpaceBusinessRoles, revokeSpaceBusinessRoleReview, type SpaceBusinessRoleOptionCatalog, type SpaceBusinessRoleReview, type SpaceMember } from "@/lib/api";
import { Button, More, Row, Rows, Select, useLoad } from "../../kit";
import { Problem, useAct, type Scope } from "./parts";
import { plainName, said } from "./words";

export type Jobs = SpaceBusinessRoleOptionCatalog["blueprints"];
/** `template|job`, the way both pickers store a choice. */
export function JobSelect({ jobs, value, onChange, empty }: { jobs: Jobs; value: string; onChange: (value: string) => void; empty: string }) {
  return (
    <Select aria-label={t("people.job.label")} value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">{empty}</option>
      {jobs.map((item) => <optgroup key={item.blueprint_id} label={plainName(item.blueprint_id)}>{item.roles.map((role) => <option key={role.id} value={`${item.blueprint_id}|${role.id}`}>{said(role.name, plainName(role.id))}</option>)}</optgroup>)}
    </Select>);
}
export const jobFields = (value: string) => { const [blueprint_id, business_role_id] = value.split("|"); return blueprint_id && business_role_id ? { blueprint_id, business_role_id } : null; };

export function JobGuides({ spaceId, session, jobs, reviews, members, nameOf, onChange }: Scope & { jobs: Jobs; reviews: SpaceBusinessRoleReview[]; members: SpaceMember[]; nameOf: (id: string) => string; onChange: () => Promise<void> }) {
  const { busy, error, act } = useAct();
  const [who, setWho] = React.useState(""), [job, setJob] = React.useState("");
  const jobName = (id: string) => said(jobs.flatMap((item) => item.roles).find((role) => role.id === id)?.name, plainName(id));
  const given = reviews.filter((review) => review.status === "proposal_only");
  if (!jobs.length && !given.length) return null;
  return (
    <More title={t("people.job.guides")}>
      <p className="n-grey">{t("people.job.intro")}</p>
      {given.length ? <Rows>{given.map((review) => <Row key={review.id} title={nameOf(review.end_user_id)} sub={jobName(review.business_role_id)}><Button size="small" busy={busy === review.id} onClick={() => void act(review.id, async () => { try { await revokeSpaceBusinessRoleReview(spaceId, session, review.id); } finally { await onChange(); } }, t("people.job.takenBack"))}>{t("people.job.takeBack")}</Button></Row>)}</Rows> : null}
      {jobs.length ? <form style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }} onSubmit={(event) => {
        event.preventDefault();
        const fields = jobFields(job);
        if (who && fields) void act("give", async () => { await createSpaceBusinessRoleReview(spaceId, session, { ...fields, end_user_id: who }); setWho(""); setJob(""); await onChange(); }, t("people.job.given"));
      }}>
        <Select aria-label={t("people.job.person")} value={who} onChange={(event) => setWho(event.target.value)}><option value="">{t("people.job.choosePerson")}</option>{members.map((member) => <option key={member.end_user_id} value={member.end_user_id}>{nameOf(member.end_user_id)}</option>)}</Select>
        <JobSelect jobs={jobs} value={job} onChange={setJob} empty={t("people.job.chooseJob")} />
        <Button type="submit" tone="soft" size="big" busy={busy === "give"} disabled={!who || !job}>{t("people.job.give")}</Button>
      </form> : null}
      <Problem>{error}</Problem>
    </More>);
}

/** What a member sees about their own job. */
export function MyJob({ spaceId, session }: Scope) {
  const { data } = useLoad(() => listMySpaceBusinessRoles(spaceId, session), [spaceId]);
  const mine = data?.roles.filter((role) => role.status !== "revoked") ?? [];
  if (!mine.length) return null;
  return (
    <Rows label={t("people.job.yours")}>{mine.map((role) => {
      const live = role.status === "proposal_only";
      return (
        <div key={role.id} className="n-stack" style={{ padding: "12px 0", gap: 8 }}>
          <strong>{said(role.name, plainName(role.business_role_id ?? t("people.job.yourJob")))}</strong>
          <span className="n-grey">{live ? said(role.description) || t("people.job.firstSteps") : t("people.job.changed")}</span>
          {live ? role.onboarding_steps?.map((step) => <div key={step.id}><strong>{said(step.title, plainName(step.id))}</strong>{step.required ? null : <span className="n-grey"> {t("people.ifYouLike")}</span>}<p className="n-grey">{said(step.instructions)}</p></div>) : null}
          {live && role.assistant_policy?.mode && role.assistant_policy.mode !== "inherit" ? <p className="n-grey">{role.assistant_policy.mode === "none" ? t("people.job.noBots") : t("people.job.readOnlyBots")}</p> : null}
        </div>);
    })}</Rows>);
}
