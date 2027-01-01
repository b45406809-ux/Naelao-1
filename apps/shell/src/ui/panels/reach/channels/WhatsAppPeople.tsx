"use client";

import { t as st } from "@/lib/i18n/screens/bots";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { beginAssistantChannelMemberContactVerification, beginAssistantWhatsAppCustomerTest, endAssistantWhatsAppCustomerTest, getAssistantWhatsAppCustomerTestStatus, listAssistantChannelMemberAccess, listSpaceMembers, revokeAssistantChannelMemberContact, setAssistantChannelMemberAccess, setAssistantChannelMemberRoutingMode, simulateAssistantChannelExtension, type AssistantChannelMemberAccess, type AssistantChannelMemberContactChallenge, type ChannelLink, type CustomerChannelSimulationResult } from "@/lib/api";
import { Button, Failed, Field, Loading, Menu, More, Note, Row, Rows, Switch, TextArea, useFeedback, useLoad } from "../../../kit";
import { CopyText, moment, Problem, useAct, type Where } from "../common";

const STATE = { get enabled() { return st("bots.mayWrite"); }, get suspended() { return st("bots.paused"); }, get revoked() { return st("bots.noAccess"); } };

function Code({ challenge, prefix = "" }: { challenge: AssistantChannelMemberContactChallenge; prefix?: string }) {
  return <Note><div className="n-stack" style={{ gap: 8 }}><span>{challenge.instructions}</span><CopyText text={`${prefix}${challenge.challenge}`} label={st("bots.copyCode")} /><span className="n-small n-grey">{st("bots.worksUntil", { time: moment(challenge.expires_at) })}</span></div></Note>;
}

/** Who of the team may write to the bots on WhatsApp, and one's own number. */
export function WhatsAppPeople({ spaceId, session, projectId, link, handler, canManage, onChange }: Where & { link: ChannelLink; handler?: string | undefined; canManage: boolean; onChange: () => Promise<void> }) {
  const { confirm, say } = useFeedback();
  const { busy, error, act } = useAct();
  const [code, setCode] = React.useState<AssistantChannelMemberContactChallenge | null>(null);
  const scope = projectId ?? null;
  const { data, error: broken, reload } = useLoad(async () => {
    const [mine, all, members] = await Promise.all([
      listAssistantChannelMemberAccess(spaceId, session, { mine: true }),
      canManage ? listAssistantChannelMemberAccess(spaceId, session) : [],
      canManage ? listSpaceMembers(spaceId, session) : [],
    ]);
    return { mine, grants: all.filter((grant) => grant.project_id === scope), members: members.filter((member) => member.status === "active") };
  }, [spaceId, session, scope, canManage]);
  if (broken) return <Failed onRetry={() => void reload()}>{broken}</Failed>;
  if (!data) return <Loading rows={2} />;
  const team = (link.member_routing_mode ?? "staff_and_customers") === "staff_and_customers";
  const setTeam = (on: boolean) => act("mode", async () => { await setAssistantChannelMemberRoutingMode(spaceId, session, on ? "staff_and_customers" : "customer_service_only"); await onChange(); }, on ? st("bots.teamToo") : st("bots.clientsOnly"));
  const allow = (user: string, status: AssistantChannelMemberAccess["status"], done: string) => act(user, async () => { await setAssistantChannelMemberAccess(spaceId, session, { user_id: user, project_id: scope, status }); await reload(); }, done);
  const invited = data.mine.some((grant) => grant.status === "enabled");
  const verified = data.mine.some((grant) => Boolean(grant.contact_verified));
  const live = Boolean(link.enabled) && team;
  return (
    <div className="n-stack">
      <Rows>
        {canManage && <Row title={st("bots.teamMay")} sub={st("bots.teamMay.b")}><Switch on={team} disabled={busy === "mode"} label={st("bots.teamMay")} onChange={(on) => void setTeam(on)} /></Row>}
        <Row title={st("bots.ownWa")} sub={!invited ? st("bots.wa.needIn") : verified ? st("bots.wa.linked") : st("bots.wa.link")}>
          {live && invited && <Button tone={verified ? "quiet" : "line"} busy={busy === "code"} onClick={() => void act("code", async () => setCode(await beginAssistantChannelMemberContactVerification(spaceId, session)))}>{verified ? st("bots.change") : st("bots.link")}</Button>}
          {verified && <Button onClick={() => confirm({ title: st("bots.unlinkQ"), text: st("bots.unlink.text"), yes: st("bots.unlink"), red: true, run: async () => { await revokeAssistantChannelMemberContact(spaceId, session); setCode(null); await reload(); say(t("t.whatsappOff")); } })}>{st("bots.unlink")}</Button>}
        </Row>
      </Rows>
      {code && <Code challenge={code} />}
      {live && verified && data.mine.filter((grant) => grant.status === "enabled").length > 1 && <p className="n-small n-grey">{st("bots.wa.multi", { spaceId })}</p>}
      <Problem>{error}</Problem>
      {canManage && (
        <More title={st("bots.whoTeam")}>
          <Rows>{data.members.map((member) => {
            const grant = data.grants.find((item) => item.user_id === member.end_user_id);
            const name = member.display_name || member.end_user_id;
            const on = grant?.status === "enabled";
            return (
              <Row key={member.end_user_id} title={name} sub={[grant ? STATE[grant.status] : st("bots.noAccess"), grant && on && !grant.contact_verified && st("bots.noNumber"), grant?.last_used_at && st("bots.lastWrote", { time: moment(grant.last_used_at) })].filter(Boolean).join(", ")}>
                <Switch on={on} disabled={busy !== null} label={st("bots.mayWriteWa", { name })} onChange={(next) => void allow(member.end_user_id, next ? "enabled" : "suspended", next ? st("bots.nameMay", { name }) : st("bots.isPaused", { name }))} />
                {grant && grant.status !== "revoked" && <Menu label={st("bots.moreFor", { name })} items={[{ label: st("bots.removeAccess"), icon: "trash", bad: true, onSelect: () => void allow(member.end_user_id, "revoked", st("bots.noLonger", { name })) }]} />}
              </Row>
            );
          })}</Rows>
        </More>
      )}
      {projectId && handler && live && <PhoneTest spaceId={spaceId} session={session} projectId={projectId} handler={handler} ready={verified && data.mine.some((grant) => grant.project_id === projectId && grant.status === "enabled")} />}
    </div>
  );
}

/** For half an hour one's own number counts as a client's. */
function PhoneTest({ spaceId, session, projectId, handler, ready }: Where & { projectId: string; handler: string; ready: boolean }) {
  const { data, reload } = useLoad(() => getAssistantWhatsAppCustomerTestStatus(spaceId, projectId, handler, session).catch(() => null), [spaceId, projectId, handler, session]);
  const [code, setCode] = React.useState<AssistantChannelMemberContactChallenge | null>(null);
  const { busy, error, act } = useAct();
  React.useEffect(() => { const timer = window.setInterval(() => void reload(), 10_000); return () => window.clearInterval(timer); }, [reload]);
  React.useEffect(() => { if (data?.active) setCode(null); }, [data?.active]);
  return (
    <More title={st("bots.pt.title")} open={Boolean(data?.active)}>
      <p className="n-grey">{data?.active ? st("bots.pt.on", { time: moment(data.expires_at) }) : st("bots.pt.off")}</p>
      {!ready && <p className="n-small n-grey">{st("bots.pt.need")}</p>}
      {code && <Code challenge={code} prefix="TEST " />}
      <Problem>{error}</Problem>
      <Button tone="line" style={{ alignSelf: "flex-start" }} busy={busy !== null} disabled={!data?.active && !ready} onClick={() => void act("test", async () => { if (data?.active) await endAssistantWhatsAppCustomerTest(spaceId, projectId, handler, session); else setCode(await beginAssistantWhatsAppCustomerTest(spaceId, projectId, handler, session)); await reload(); })}>{data?.active ? st("bots.pt.stop") : st("bots.getCode")}</Button>
    </More>
  );
}

export function TryAsClient({ spaceId, session, projectId, handler }: Where & { projectId: string; handler: string }) {
  const [text, setText] = React.useState("");
  const [result, setResult] = React.useState<CustomerChannelSimulationResult | null>(null);
  const { busy, error, act } = useAct();
  return (
    <section className="n-stack">
      <Field label={st("bots.tryClient")} hint={st("bots.tryClient.h")}><TextArea rows={2} style={{ minHeight: 64 }} maxLength={2000} placeholder={st("bots.friday")} value={text} onChange={(event) => { setText(event.target.value); setResult(null); }} /></Field>
      <Button tone="line" style={{ alignSelf: "flex-start" }} busy={busy !== null} disabled={!text.trim()} onClick={() => void act("try", async () => setResult(await simulateAssistantChannelExtension(spaceId, session, { project_id: projectId, extension_instance_id: handler, test_message: text.trim() })))}>{st("bots.ask")}</Button>
      <Problem>{error}</Problem>
      {result && <Outcome result={result} />}
    </section>
  );
}

type Shown = Pick<CustomerChannelSimulationResult, "handoff" | "reply" | "answer_request" | "staged_session_updates">;
/** What would have happened, for a try and for a replay. */
export function Outcome({ result }: { result: Shown }) {
  return (
    <Note role="status"><div className="n-stack" style={{ gap: 8 }}>
      {result.reply && <span><strong>{st("bots.out.answer")}</strong> {result.reply.text}</span>}
      {result.handoff && <span>{st("bots.out.handoff")}</span>}
      {result.answer_request && <span><strong>{st("bots.out.lookup")}</strong> {result.answer_request.attachment_count > 0 ? st("bots.out.files", { question: result.answer_request.question, count: result.answer_request.attachment_count }) : result.answer_request.question}</span>}
      {!result.reply && !result.handoff && !result.answer_request && <span>{st("bots.out.nothing")}</span>}
      {result.staged_session_updates ? <More title={st("bots.out.remember")}><pre className="n-pre" style={{ maxHeight: 180 }}>{JSON.stringify(result.staged_session_updates, null, 2)}</pre></More> : null}
    </div></Note>
  );
}
