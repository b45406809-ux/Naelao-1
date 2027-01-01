"use client";

// One part of a Space (a front office, a field crew): its bots, and the messages it trades with other parts.

import { t as st } from "@/lib/i18n/screens/people";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import {
  createSubspaceBlackboardRoute, decideSubspaceRouteProposal, listDepartmentProjects, listDepartments, listSubspaceBlackboardMessages, listSubspaceBlackboardRoutes, listSubspaceRouteProposals,
  openSubspaceResource, publishSubspaceBlackboardBroadcast, publishSubspaceBlackboardMessage, revokeSubspaceBlackboardRoute, type SubspaceBlackboardMessage, type SubspaceBlackboardRoute, type SubspaceResourceDocument,
} from "@/lib/api";
import { Button, Empty, Failed, IconButton, Loading, More, PanelHead, Row, Rows, Select, TextArea, useFeedback, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { ago, names } from "../work/format";
import { BotFace, Problem, errorText, useAct, type Scope } from "./parts";

const KIND = {
  question: ["people.part.question", "people.part.questions"], blocker: ["people.part.blocker", "people.part.blockers"], finding: ["people.part.finding", "people.part.findings"], completion: ["people.part.completion", "people.part.completions"],
  verification: ["people.part.verification", "people.part.verifications"], artifact: ["people.part.artifact", "people.part.artifacts"], risk: ["people.part.risk", "people.part.risks"],
} as const;
const kindName = (kind: string) => st(KIND[kind as keyof typeof KIND]?.[0] ?? "people.part.message");
const kinds = (list: string[]) => names(list.map((kind) => st(KIND[kind as keyof typeof KIND]?.[1] ?? "people.part.messages")));
type Link = SubspaceBlackboardRoute & { messages: SubspaceBlackboardMessage[] };

export function Part({ spaceId, session, partId }: Scope & { partId: string }) {
  const { go } = useShell();
  const { say, confirm } = useFeedback();
  const { busy, error, act } = useAct();
  const base = useLoad(async () => {
    const [parts, bots] = await Promise.all([listDepartments(spaceId, session), listDepartmentProjects(spaceId, partId, session)]);
    const part = parts.find((item) => item.id === partId && item.parent_id === spaceId);
    if (!part) throw new Error(st("people.part.gone"));
    return { part, bots, others: parts.filter((item) => item.id !== partId && item.parent_id === spaceId), nested: parts.filter((item) => item.parent_id === partId && item.status === "active") };
  }, [spaceId, partId]);
  const links = useLoad<Link[]>(async () => Promise.all((await listSubspaceBlackboardRoutes(spaceId, partId, session)).map(async (route) => ({ ...route, messages: await listSubspaceBlackboardMessages(spaceId, partId, route.route_id, session) }))), [spaceId, partId]);
  // Suggestions are switched off for some accounts; then there is simply nothing to show.
  const ideas = useLoad(async () => (await listSubspaceRouteProposals(spaceId, session).catch(() => [])).filter((item) => item.source_subspace_id === partId || item.target_subspace_id === partId), [spaceId, partId]);
  const [peer, setPeer] = React.useState(""), [text, setText] = React.useState(""), [to, setTo] = React.useState<string[]>([]);
  const back = <IconButton icon="back" label={st("people.set.backToSpaces")} onClick={() => go("spaces")} />;
  if (base.error) return <><PanelHead title={<span className="n-line">{back}{st("people.part.of")}</span>} /><Failed onRetry={() => void base.reload()}>{base.error}</Failed></>;
  if (!base.data) return <Loading />;
  const { part, bots, others, nested } = base.data, routes = links.data ?? [];
  const nameOf = (id: string) => id === partId ? part.name : others.find((item) => item.id === id)?.name ?? st("people.part.another");
  const outgoing = routes.filter((route) => route.source_subspace_id === partId), linked = new Set(outgoing.map((route) => route.target_subspace_id));
  const free = others.filter((item) => item.status === "active" && !linked.has(item.id));

  const send = (event: React.FormEvent) => {
    event.preventDefault();
    const body = text.trim(), chosen = outgoing.filter((route) => outgoing.length === 1 || to.includes(route.route_id));
    if (!body || !chosen.length) return;
    void act("send", async () => {
      if (chosen.length === 1) await publishSubspaceBlackboardMessage(spaceId, partId, { routeId: chosen[0]!.route_id, id: crypto.randomUUID(), kind: "question", text: body }, session);
      else await publishSubspaceBlackboardBroadcast(spaceId, partId, { id: crypto.randomUUID(), routeIds: chosen.map((route) => route.route_id), kind: "finding", text: body }, session);
      setText(""); setTo([]); await links.reload();
    }, st("people.part.sentTo", { names: names(chosen.map((route) => nameOf(route.target_subspace_id))) }));
  };
  return (
    <>
      <PanelHead title={<span className="n-line" style={{ marginInlineStart: -8, flexWrap: "nowrap" }}>{back}{part.name}</span>} />
      <div className="n-stack" style={{ marginTop: 10 }}>
        {bots.length ? <Rows label={st("people.part.botsHere")}>{bots.map((bot) => <Row key={bot.id} lead={<BotFace id={bot.id} name={bot.name} />} title={bot.name} sub={bot.description} onOpen={() => go(`bots/${bot.id}`)} />)}</Rows>
          : <Empty title={st("people.part.noBots")}><span>{st("people.part.addBot", { name: part.name })}</span><Button tone="soft" onClick={() => go("bots")}>{st("people.part.yourBots")}</Button></Empty>}
        {nested.length ? <Rows label={st("people.part.inside")}>{nested.map((item) => <Row key={item.id} title={item.name} />)}</Rows> : null}
        <Problem>{error}</Problem>
        {ideas.data?.length ? <Rows label={st("people.part.suggestedLinks")}>{ideas.data.map((idea) => <Row key={idea.id} title={st("people.part.fromTo", { from: idea.source_subspace_name, to: idea.target_subspace_name })} sub={st("people.part.couldSend", { kinds: kinds(idea.allowed_kinds) })}>
          {(["dismiss", "approve"] as const).map((decision) => <Button key={decision} size="small" tone={decision === "approve" ? "dark" : "quiet"} busy={busy === idea.id + decision} onClick={() => void act(idea.id + decision, async () => { try { await decideSubspaceRouteProposal(spaceId, { id: idea.id, decision, ...(decision === "approve" ? { route_id: crypto.randomUUID() } : {}) }, session); } finally { await Promise.all([ideas.reload(), links.reload()]); } }, decision === "approve" ? st("people.part.linked") : st("people.part.dismissed"))}>{decision === "approve" ? st("people.part.linkThem") : st("people.no")}</Button>)}</Row>)}</Rows> : null}
        {links.error ? <Failed onRetry={() => void links.reload()}>{st("people.part.messagesFailed")}</Failed> : null}
        {outgoing.length ? <form onSubmit={send} className="n-stack" style={{ gap: 10 }}>
          <h3>{outgoing.length === 1 ? st("people.part.askName", { name: nameOf(outgoing[0]!.target_subspace_id) }) : st("people.part.tellOthers")}</h3>
          {outgoing.length > 1 ? <div className="n-line">{outgoing.map((route) => { const on = to.includes(route.route_id); return <button key={route.route_id} type="button" className="n-chip" aria-pressed={on} disabled={!on && to.length >= 10} onClick={() => setTo((now) => on ? now.filter((id) => id !== route.route_id) : [...now, route.route_id])}>{nameOf(route.target_subspace_id)}</button>; })}</div> : null}
          <TextArea aria-label={st("people.part.messageLabel")} rows={2} maxLength={4000} placeholder={outgoing.length === 1 ? st("people.part.needFromThem") : st("people.part.shouldKnow")} value={text} onChange={(event) => setText(event.target.value)} />
          <div><Button type="submit" tone="dark" busy={busy === "send"} disabled={!text.trim() || (outgoing.length > 1 && !to.length)}>{st("people.send")}</Button></div>
        </form> : null}
        {routes.map((route) => <Thread key={route.route_id} spaceId={spaceId} session={session} partId={partId} route={route} nameOf={nameOf} onSent={links.reload}
          onUnlink={() => confirm({ title: st("people.part.unlinkTitle", { a: nameOf(route.source_subspace_id), b: nameOf(route.target_subspace_id) }), text: st("people.part.unlinkText"), yes: st("people.part.unlink"), red: true, run: async () => { try { await revokeSubspaceBlackboardRoute(spaceId, route.route_id, session); } catch (cause) { throw new Error(errorText(cause)); } await links.reload(); say(t("t.unlinked")); } })} />)}
        {free.length ? <More title={st("people.part.linkAnother")} open={!routes.length}>
          <p className="n-grey">{st("people.part.linkText")}</p>
          <form className="n-line" onSubmit={(event) => { event.preventDefault(); if (peer) void act("link", async () => { await createSubspaceBlackboardRoute(spaceId, { id: crypto.randomUUID(), sourceSubspaceId: partId, targetSubspaceId: peer, allowedKinds: ["question", "blocker", "finding", "completion", "verification"], allowReply: true }, session); setPeer(""); await links.reload(); }, st("people.part.linkedTo", { name: nameOf(peer) })); }}>
            <Select aria-label={st("people.part.toLink")} value={peer} onChange={(event) => setPeer(event.target.value)} style={{ flex: "1 1 160px", width: "auto" }}><option value="">{st("people.part.choose")}</option>{free.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select>
            <Button type="submit" tone="soft" size="big" busy={busy === "link"} disabled={!peer}>{st("people.part.link")}</Button>
          </form>
        </More> : null}
      </div>
    </>
  );
}

function Thread({ spaceId, session, partId, route, nameOf, onSent, onUnlink }: Scope & { partId: string; route: Link; nameOf: (id: string) => string; onSent: () => Promise<void>; onUnlink: () => void }) {
  const { busy, error, act } = useAct();
  const [answering, setAnswering] = React.useState(""), [text, setText] = React.useState("");
  const [files, setFiles] = React.useState<Record<string, SubspaceResourceDocument | "refused">>({});
  const answered = new Set(route.messages.map((message) => message.replyTo).filter(Boolean)), incoming = route.target_subspace_id === partId;
  const open = (message: SubspaceBlackboardMessage) => void act(message.id, async () => {
    const file = await openSubspaceResource(spaceId, route.route_id, message.id, session).catch(() => "refused" as const);
    setFiles((now) => ({ ...now, [message.id]: file }));
  });
  return (
    <section>
      <div className="n-line"><span className="n-label" style={{ margin: "8px 0", flex: 1 }}>{st("people.part.fromTo", { from: nameOf(route.source_subspace_id), to: nameOf(route.target_subspace_id) })}</span>{route.can_manage ? <Button size="small" onClick={onUnlink}>{st("people.part.unlink")}</Button> : null}</div>
      <div className="n-rows">{route.messages.length ? route.messages.map((message) => {
        const file = files[message.id], canAnswer = incoming && route.allow_reply && message.senderSubspaceId !== partId && (message.kind === "question" || message.kind === "blocker") && !answered.has(message.id);
        return (
          <div key={message.id} className="n-stack" style={{ padding: "11px 0", gap: 6 }}>
            <span className="n-row-sub">{st("people.part.fromWhen", { kind: kindName(message.kind), name: nameOf(message.senderSubspaceId), when: ago(message.createdAt) })}</span>
            <span style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{message.text}</span>
            {message.resource_ref ? file === "refused" ? <span className="n-grey">{st("people.part.noAccess")}</span> : file ? <><strong>{file.title}</strong><pre className="n-pre">{file.content}</pre></>
              : message.senderSubspaceId === partId ? <span className="n-grey">{st("people.part.withDoc")}</span> : <div><Button size="small" tone="line" busy={busy === message.id} onClick={() => open(message)}>{st("people.part.openDoc")}</Button></div> : null}
            {canAnswer ? answering === message.id ? <form className="n-stack" style={{ gap: 8 }} onSubmit={(event) => { event.preventDefault(); if (text.trim()) void act("answer", async () => { await publishSubspaceBlackboardMessage(spaceId, partId, { routeId: route.route_id, id: crypto.randomUUID(), kind: "completion", text: text.trim(), replyTo: message.id }, session); setText(""); setAnswering(""); await onSent(); }, st("people.part.answered")); }}>
              <TextArea aria-label={st("people.part.yourAnswer")} rows={2} maxLength={4000} value={text} onChange={(event) => setText(event.target.value)} /><div className="n-line"><Button type="submit" size="small" tone="dark" busy={busy === "answer"} disabled={!text.trim()}>{st("people.part.sendAnswer")}</Button><Button size="small" onClick={() => setAnswering("")}>{st("people.cancel")}</Button></div>
            </form> : <div><Button size="small" tone="line" onClick={() => { setText(""); setAnswering(message.id); }}>{st("people.part.answer")}</Button></div> : null}
          </div>);
      }) : <p className="n-grey" style={{ padding: "11px 0" }}>{st("people.part.nothing")}</p>}</div>
      <Problem>{error}</Problem>
    </section>
  );
}
