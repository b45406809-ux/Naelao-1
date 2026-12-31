"use client";

// One part of a Space (a front office, a field crew): its bots, and the messages it trades with other parts.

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

const KIND: Record<string, string> = { question: "Question", blocker: "Stuck", finding: "Update", completion: "Answer", verification: "Check", artifact: "File", risk: "Risk" };
const kinds = (list: string[]) => names(list.map((kind) => `${(KIND[kind] ?? "message").toLowerCase()}s`.replace("stucks", "blockers")));
type Link = SubspaceBlackboardRoute & { messages: SubspaceBlackboardMessage[] };

export function Part({ spaceId, session, partId }: Scope & { partId: string }) {
  const { go } = useShell();
  const { say, confirm } = useFeedback();
  const { busy, error, act } = useAct();
  const base = useLoad(async () => {
    const [parts, bots] = await Promise.all([listDepartments(spaceId, session), listDepartmentProjects(spaceId, partId, session)]);
    const part = parts.find((item) => item.id === partId && item.parent_id === spaceId);
    if (!part) throw new Error("This part is not in the open Space any more.");
    return { part, bots, others: parts.filter((item) => item.id !== partId && item.parent_id === spaceId), nested: parts.filter((item) => item.parent_id === partId && item.status === "active") };
  }, [spaceId, partId]);
  const links = useLoad<Link[]>(async () => Promise.all((await listSubspaceBlackboardRoutes(spaceId, partId, session)).map(async (route) => ({ ...route, messages: await listSubspaceBlackboardMessages(spaceId, partId, route.route_id, session) }))), [spaceId, partId]);
  // Suggestions are switched off for some accounts; then there is simply nothing to show.
  const ideas = useLoad(async () => (await listSubspaceRouteProposals(spaceId, session).catch(() => [])).filter((item) => item.source_subspace_id === partId || item.target_subspace_id === partId), [spaceId, partId]);
  const [peer, setPeer] = React.useState(""), [text, setText] = React.useState(""), [to, setTo] = React.useState<string[]>([]);
  const back = <IconButton icon="back" label="Back to Spaces" onClick={() => go("spaces")} />;
  if (base.error) return <><PanelHead title={<span className="n-line">{back}Part of the Space</span>} /><Failed onRetry={() => void base.reload()}>{base.error}</Failed></>;
  if (!base.data) return <Loading />;
  const { part, bots, others, nested } = base.data, routes = links.data ?? [];
  const nameOf = (id: string) => id === partId ? part.name : others.find((item) => item.id === id)?.name ?? "Another part";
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
    }, `Sent to ${names(chosen.map((route) => nameOf(route.target_subspace_id)))}`);
  };
  return (
    <>
      <PanelHead title={<span className="n-line" style={{ marginInlineStart: -8, flexWrap: "nowrap" }}>{back}{part.name}</span>} />
      <div className="n-stack" style={{ marginTop: 10 }}>
        {bots.length ? <Rows label="Bots here">{bots.map((bot) => <Row key={bot.id} lead={<BotFace id={bot.id} name={bot.name} />} title={bot.name} sub={bot.description} onOpen={() => go(`bots/${bot.id}`)} />)}</Rows>
          : <Empty title="No bots here yet"><span>Open a bot&apos;s settings and add it to {part.name}.</span><Button tone="soft" onClick={() => go("bots")}>Your bots</Button></Empty>}
        {nested.length ? <Rows label="Inside this part">{nested.map((item) => <Row key={item.id} title={item.name} />)}</Rows> : null}
        <Problem>{error}</Problem>
        {ideas.data?.length ? <Rows label="Suggested links">{ideas.data.map((idea) => <Row key={idea.id} title={`${idea.source_subspace_name} to ${idea.target_subspace_name}`} sub={`They could send each other ${kinds(idea.allowed_kinds)}`}>
          {(["dismiss", "approve"] as const).map((decision) => <Button key={decision} size="small" tone={decision === "approve" ? "dark" : "quiet"} busy={busy === idea.id + decision} onClick={() => void act(idea.id + decision, async () => { try { await decideSubspaceRouteProposal(spaceId, { id: idea.id, decision, ...(decision === "approve" ? { route_id: crypto.randomUUID() } : {}) }, session); } finally { await Promise.all([ideas.reload(), links.reload()]); } }, decision === "approve" ? "Linked" : "Dismissed")}>{decision === "approve" ? "Link them" : "No"}</Button>)}</Row>)}</Rows> : null}
        {links.error ? <Failed onRetry={() => void links.reload()}>The messages between parts did not load.</Failed> : null}
        {outgoing.length ? <form onSubmit={send} className="n-stack" style={{ gap: 10 }}>
          <h3>{outgoing.length === 1 ? `Ask ${nameOf(outgoing[0]!.target_subspace_id)}` : "Tell other parts"}</h3>
          {outgoing.length > 1 ? <div className="n-line">{outgoing.map((route) => { const on = to.includes(route.route_id); return <button key={route.route_id} type="button" className="n-chip" aria-pressed={on} disabled={!on && to.length >= 10} onClick={() => setTo((now) => on ? now.filter((id) => id !== route.route_id) : [...now, route.route_id])}>{nameOf(route.target_subspace_id)}</button>; })}</div> : null}
          <TextArea aria-label="Message" rows={2} maxLength={4000} placeholder={outgoing.length === 1 ? "What do you need from them?" : "What should they know?"} value={text} onChange={(event) => setText(event.target.value)} />
          <div><Button type="submit" tone="dark" busy={busy === "send"} disabled={!text.trim() || (outgoing.length > 1 && !to.length)}>Send</Button></div>
        </form> : null}
        {routes.map((route) => <Thread key={route.route_id} spaceId={spaceId} session={session} partId={partId} route={route} nameOf={nameOf} onSent={links.reload}
          onUnlink={() => confirm({ title: `Unlink ${nameOf(route.source_subspace_id)} and ${nameOf(route.target_subspace_id)}?`, text: "They can't send each other messages any more, and the ones they sent disappear from view.", yes: "Unlink", red: true, run: async () => { try { await revokeSubspaceBlackboardRoute(spaceId, route.route_id, session); } catch (cause) { throw new Error(errorText(cause)); } await links.reload(); say(t("t.unlinked")); } })} />)}
        {free.length ? <More title="Link to another part" open={!routes.length}>
          <p className="n-grey">Linked parts can send each other questions, updates and answers. You need to manage both.</p>
          <form className="n-line" onSubmit={(event) => { event.preventDefault(); if (peer) void act("link", async () => { await createSubspaceBlackboardRoute(spaceId, { id: crypto.randomUUID(), sourceSubspaceId: partId, targetSubspaceId: peer, allowedKinds: ["question", "blocker", "finding", "completion", "verification"], allowReply: true }, session); setPeer(""); await links.reload(); }, `Linked to ${nameOf(peer)}`); }}>
            <Select aria-label="Part to link to" value={peer} onChange={(event) => setPeer(event.target.value)} style={{ flex: "1 1 160px", width: "auto" }}><option value="">Choose a part</option>{free.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select>
            <Button type="submit" tone="soft" size="big" busy={busy === "link"} disabled={!peer}>Link</Button>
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
      <div className="n-line"><span className="n-label" style={{ margin: "8px 0", flex: 1 }}>{nameOf(route.source_subspace_id)} to {nameOf(route.target_subspace_id)}</span>{route.can_manage ? <Button size="small" onClick={onUnlink}>Unlink</Button> : null}</div>
      <div className="n-rows">{route.messages.length ? route.messages.map((message) => {
        const file = files[message.id], canAnswer = incoming && route.allow_reply && message.senderSubspaceId !== partId && (message.kind === "question" || message.kind === "blocker") && !answered.has(message.id);
        return (
          <div key={message.id} className="n-stack" style={{ padding: "11px 0", gap: 6 }}>
            <span className="n-row-sub">{KIND[message.kind] ?? "Message"} from {nameOf(message.senderSubspaceId)}, {ago(message.createdAt)}</span>
            <span style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{message.text}</span>
            {message.resource_ref ? file === "refused" ? <span className="n-grey">You can&apos;t open this document. Ask its owner to share it with your part.</span> : file ? <><strong>{file.title}</strong><pre className="n-pre">{file.content}</pre></>
              : message.senderSubspaceId === partId ? <span className="n-grey">With a document</span> : <div><Button size="small" tone="line" busy={busy === message.id} onClick={() => open(message)}>Open document</Button></div> : null}
            {canAnswer ? answering === message.id ? <form className="n-stack" style={{ gap: 8 }} onSubmit={(event) => { event.preventDefault(); if (text.trim()) void act("answer", async () => { await publishSubspaceBlackboardMessage(spaceId, partId, { routeId: route.route_id, id: crypto.randomUUID(), kind: "completion", text: text.trim(), replyTo: message.id }, session); setText(""); setAnswering(""); await onSent(); }, "Answered"); }}>
              <TextArea aria-label="Your answer" rows={2} maxLength={4000} value={text} onChange={(event) => setText(event.target.value)} /><div className="n-line"><Button type="submit" size="small" tone="dark" busy={busy === "answer"} disabled={!text.trim()}>Send answer</Button><Button size="small" onClick={() => setAnswering("")}>Cancel</Button></div>
            </form> : <div><Button size="small" tone="line" onClick={() => { setText(""); setAnswering(message.id); }}>Answer</Button></div> : null}
          </div>);
      }) : <p className="n-grey" style={{ padding: "11px 0" }}>Nothing sent yet.</p>}</div>
      <Problem>{error}</Problem>
    </section>
  );
}
