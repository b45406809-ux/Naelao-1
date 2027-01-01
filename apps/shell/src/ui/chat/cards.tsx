"use client";

// Everything that can sit under a message: a decision, a question, a file, a source, a review, an app to connect.

import * as React from "react";
import {
  alwaysApproveAction, answerQuestion, approveAction, decidePullRequestCard, getArtifact, getConnectorStatus, getMessages, listPullRequestCards, rejectAction, resolveCitation, resolveInterruptedRun,
  type ArtifactContent, type InterruptedRun, type Message, type PendingApproval, type RunPendingApproval, type SessionCredentials,
} from "@/lib/api";
import { startConnectorConnect, submitManualConnectorKey } from "@/lib/connectorActions";
import { userFacingErrorMessage } from "@/lib/user-facing-errors";
import { currentLocale, t } from "@/lib/i18n/translator";
import { t as st } from "@/lib/i18n/screens/chat";
import { Icon } from "../icons";
import { Bar, Button, Dialog, Field, Input, Note, Pill, Ring, plainError, useFeedback, useLoad } from "../kit";
import { HtmlPreviewFrame } from "./HtmlPreviewFrame";
import { Markdown } from "./Markdown";
import { humanAction, paramPreview } from "./human-action";
import { agentDisplayName } from "./message-helpers";

type Scope = { spaceId: string; session: SessionCredentials };

/** Turns a stored request into the shape a run hands over, so one card draws both. */
export function requestOf(item: PendingApproval): RunPendingApproval {
  const parse = <T,>(text: string | null | undefined): T | undefined => { try { return text ? JSON.parse(text) as T : undefined; } catch { return undefined; } };
  if (item.kind === "question") {
    return { approval_id: item.id, question_id: item.id, action_name: "AskUser", question: item.question ?? st("chat.request.missing"), options: parse<string[]>(item.options_json) ?? [], ...((questions) => questions ? { questions } : {})(parse<NonNullable<RunPendingApproval["questions"]>>(item.questions_json)) };
  }
  const params = parse<Record<string, unknown>>(item.tool_input);
  return { approval_id: item.id, action_name: item.tool_name, ...(params ? { params } : {}), ...(item.action_description ? { description: item.action_description } : {}), expires_at: item.expires_at };
}

/** The two reasons the leak rules give (spec P29.02), said in the person's language with the words or site whole. */
function ruleReason(description: string | undefined): { text: string; address?: string } | undefined {
  const address = /^The bot wants to send words copied from your private data[^:]*: ([\s\S]+)$/.exec(description ?? "")?.[1];
  if (address) return { text: st("chat.ui.askSearch"), address };
  const site = /^The bot wants to type into a page on (\S+), /.exec(description ?? "")?.[1];
  return site ? { text: st("chat.ui.askTyping", { site }) } : undefined;
}

/** The bot stopped before doing something and needs a yes or no. */
export function DecisionCard({ spaceId, session, request, who, onDone }: Scope & { request: RunPendingApproval; who: string; onDone?: ((answer: "approved" | "declined") => void) | undefined }) {
  const [busy, setBusy] = React.useState(false);
  const [done, setDone] = React.useState<"approved" | "declined" | null>(null);
  const [why, setWhy] = React.useState<string | null>(null);
  const [always, setAlways] = React.useState<"" | "done" | "failed">("");
  const [failed, setFailed] = React.useState(false);
  const params = Object.entries(request.params ?? {}).slice(0, 6);
  const rule = ruleReason(request.description);
  const act = async (answer: "approved" | "declined", alwaysAllow = false) => {
    setBusy(true); setFailed(false);
    try {
      if (answer === "approved") await approveAction(spaceId, request.approval_id, session);
      else await rejectAction(spaceId, request.approval_id, why?.trim() || t("appr.declinedFromChat"), session);
      setDone(answer);
      onDone?.(answer);
      if (alwaysAllow) await alwaysApproveAction(spaceId, request.action_name, session).then(() => setAlways("done"), () => setAlways("failed"));
    } catch { setFailed(true); } finally { setBusy(false); }
  };
  return (
    <div className="n-card" role="group" aria-label={t("appr.group", { who })}>
      <strong>{t("appr.wants", { who, action: currentLocale() === "en" ? humanAction(request.action_name) : request.action_name })}</strong>
      {rule && <p>{rule.text}{rule.address && <><br /><code style={{ overflowWrap: "anywhere" }}>{rule.address}</code></>}</p>}
      {params.length > 0 && <dl className="n-params">{params.map(([key, value]) => <React.Fragment key={key}><dt>{key.replace(/[_-]+/g, " ")}</dt><dd>{paramPreview(value)}</dd></React.Fragment>)}</dl>}
      {done ? <span className="n-status"><Ring state={done === "approved" ? "done" : "failed"} />{done === "approved" ? t("appr.approvedCarries") : t("appr.skipped")}{always === "done" && ` ${t("appr.wontAsk")}`}{always === "failed" && ` ${t("appr.adminOnly")}`}</span>
        : why !== null ? <><Input autoFocus value={why} onChange={(event) => setWhy(event.target.value)} placeholder={t("appr.whyNotOptional")} aria-label={t("appr.whyNot")} /><span className="n-card-end"><Button tone="dark" busy={busy} onClick={() => void act("declined")}>{t("appr.skipIt")}</Button><Button disabled={busy} onClick={() => setWhy(null)}>{t("appr.back")}</Button></span></>
          : <span className="n-card-end"><Button tone="dark" busy={busy} onClick={() => void act("approved")}>{t("appr.approve")}</Button><Button disabled={busy} onClick={() => setWhy("")}>{t("appr.skip")}</Button>{/* Reads of a connected app no longer ask, so this card is a change: trusting `mcp.call` would stop it asking for every app. */}{request.action_name !== "mcp.call" && !rule && <Button disabled={busy} className="n-grey" onClick={() => void act("approved", true)}>{t("appr.always")}</Button>}</span>}
      {failed && <Note tone="bad">{t("appr.failed")}</Note>}
    </div>
  );
}

/** True while an input method is composing. Safari ends composition before the Enter key, which then reads 229. */
export const composing = (event: React.KeyboardEvent) => event.nativeEvent.isComposing || event.keyCode === 229;
/** A touch screen keyboard has no Shift+Enter, so there Enter is a new line and the Send button sends. */
export const touchKeyboard = () => window.matchMedia("(hover: none) and (pointer: coarse)").matches;

/** The bot is waiting for an answer: one question or a few. */
export function QuestionCard({ spaceId, session, request, who, onDone }: Scope & { request: RunPendingApproval; who: string; onDone?: (() => void) | undefined }) {
  const items = request.questions?.length ? request.questions.slice(0, 5) : [{ question: request.question ?? t("q.missing"), ...(request.options?.length ? { options: request.options } : {}) }];
  const [answers, setAnswers] = React.useState<string[]>(() => items.map(() => ""));
  const [state, setState] = React.useState<"" | "busy" | "done" | "failed">("");
  const id = request.question_id ?? request.approval_id;
  const send = async (values: string[]) => {
    if (!id || !values.every((value) => value.trim())) return;
    setState("busy");
    try {
      await answerQuestion(spaceId, id, items.length === 1 ? values[0]!.trim() : JSON.stringify(items.map((item, index) => ({ question: item.question, answer: values[index]!.trim() }))), session);
      setState("done"); onDone?.();
    } catch { setState("failed"); }
  };
  const set = (index: number, value: string) => setAnswers((now) => now.map((answer, at) => at === index ? value : answer));
  if (state === "done") return <span className="n-status"><Ring state="done" />{t("q.thanks", { who })}</span>;
  return (
    <div className="n-card" role="group" aria-label={t("q.group", { who })}>
      {items.map((item, index) => (
        <div key={`${item.question}-${index}`} className="n-stack" style={{ gap: 8 }}>
          <strong>{item.question}</strong>
          {item.options?.length ? <span className="n-line">{item.options.map((option) => <button key={option} type="button" className="n-chip" aria-pressed={answers[index] === option} disabled={state === "busy"} onClick={() => { set(index, option); if (items.length === 1) void send([option]); }}>{option}</button>)}</span> : null}
          <Input value={answers[index] ?? ""} onChange={(event) => set(index, event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !composing(event) && index === items.length - 1) void send(answers); }} placeholder={item.options?.length ? t("q.orType") : t("q.type")} aria-label={item.question} disabled={state === "busy"} />
        </div>))}
      <span className="n-card-end"><Button tone="dark" busy={state === "busy"} disabled={!answers.every((answer) => answer.trim())} onClick={() => void send(answers)}>{t("q.send")}</Button></span>
      {state === "failed" && <Note tone="bad">{t("q.failed")}</Note>}
    </div>
  );
}

export function RequestCard(props: Scope & { request: RunPendingApproval; who: string; onDone?: ((resume: boolean) => void) | undefined }) {
  const { onDone, ...rest } = props;
  return props.request.question || props.request.questions?.length ? <QuestionCard {...rest} onDone={() => onDone?.(true)} /> : <DecisionCard {...rest} onDone={(answer) => onDone?.(answer === "approved")} />;
}

export function saveText(name: string, text: string, type?: string) {
  const url = URL.createObjectURL(new Blob([text], { type: type || "text/plain" }));
  const link = document.createElement("a");
  link.href = url; link.download = name; document.body.appendChild(link); link.click(); link.remove();
  URL.revokeObjectURL(url);
}
export const isHtml = (type: string | undefined, name: string) => (type ?? "").includes("html") || /\.html?$/i.test(name);

/** Shows what is inside a file: a page, a formatted note, or plain text. */
export function FileView({ file, name, height = 420, interactive }: { file: { content?: string | null | undefined; content_type?: string | null | undefined; binary?: boolean | undefined; too_large?: boolean | undefined }; name: string; height?: number | string; interactive?: boolean }) {
  if (file.too_large || file.binary || !file.content) return <Note>{file.binary ? st("chat.file.cantShow") : file.too_large ? st("chat.file.tooLarge") : st("chat.file.empty")}</Note>;
  if (isHtml(file.content_type ?? undefined, name)) return <HtmlPreviewFrame html={file.content} title={name} height={height} interactive={interactive ?? false} />;
  if (/\.(md|markdown)$/i.test(name) || file.content_type?.includes("markdown")) return <Markdown text={file.content} />;
  return <pre className="n-pre">{file.content}</pre>;
}

export function FileCard({ spaceId, session, artifactId, name, type }: Scope & { artifactId: string; name: string; type?: string | undefined }) {
  const { data, error } = useLoad<ArtifactContent>(() => getArtifact(spaceId, artifactId, session), [spaceId, artifactId]);
  const [open, setOpen] = React.useState(false);
  return (
    <div className="n-card" style={{ padding: 10 }}>
      <span className="n-line" style={{ flexWrap: "nowrap" }}><Icon name="file" size={18} /><span className="n-row-text" style={{ flexBasis: 0 }}><strong style={{ overflowWrap: "anywhere" }}>{name}</strong><span className="n-row-sub">{error ? st("chat.file.loadFailed") : isHtml(data?.content_type ?? type, name) ? st("chat.file.page") : st("chat.file.file")}</span></span>
        <Button size="small" tone="soft" onClick={() => setOpen(true)}>{st("chat.open")}</Button></span>
      {open && <Dialog wide title={name} onClose={() => setOpen(false)}>{error ? <Note tone="bad">{error}</Note> : data ? <FileView file={data} name={name} interactive /> : <span className="n-grey">{st("chat.loading")}</span>}
        <div className="n-dialog-end"><Button onClick={() => setOpen(false)}>{st("chat.close")}</Button><Button tone="dark" icon="download" disabled={!data?.content} onClick={() => data?.content && saveText(name, data.content, data.content_type)}>{st("chat.file.download")}</Button></div></Dialog>}
    </div>
  );
}

/** An app the bot needed and could not use yet. */
export function ConnectCard({ spaceId, session, id, name, onContinue }: Scope & { id: string; name: string; onContinue?: (() => void) | undefined }) {
  const { data: app } = useLoad(() => getConnectorStatus(spaceId, session).then((all) => all.find((item) => item.id === id) ?? null), [spaceId, id]);
  const [busy, setBusy] = React.useState(false);
  const [key, setKey] = React.useState<string | null>(null);
  const [error, setError] = React.useState("");
  const [saved, setSaved] = React.useState(false);
  if (saved || (app?.connected && !app.needs_reconnect)) return onContinue ? <div className="n-soft"><span>{st("chat.connect.done", { name })}</span><Button size="small" tone="dark" className="n-push" onClick={onContinue}>{st("chat.connect.carryOn")}</Button></div> : null;
  const run = async (work: () => Promise<void>) => { setBusy(true); setError(""); try { await work(); } catch (cause) { setError(plainError(cause)); } finally { setBusy(false); } };
  return (
    <div className="n-card"><strong>{app?.needs_reconnect ? st("chat.connect.reconnectName", { name }) : st("chat.connect.connectName", { name })}</strong><span className="n-grey">{app?.needs_reconnect ? st("chat.connect.expired") : st("chat.connect.needed")}</span>
      {key !== null && <Field label={st("chat.connect.key")}><Input type="password" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} /></Field>}
      <span className="n-card-end">{key === null ? <Button tone="dark" busy={busy} disabled={!app} onClick={() => void run(async () => { if ((await startConnectorConnect(spaceId, session, app!, window.location.href)).needsManualKey) setKey(""); })}>{app?.needs_reconnect ? st("chat.connect.reconnect") : st("chat.connect.connect")}</Button>
        : <Button tone="dark" busy={busy} disabled={!key.trim()} onClick={() => void run(async () => { await submitManualConnectorKey(spaceId, session, id, key.trim()); setKey(null); setSaved(true); })}>{st("chat.save")}</Button>}</span>
      {error && <Note tone="bad">{error}</Note>}
    </div>
  );
}

/** A code change that waits for a yes before it goes in. */
export function ReviewCard({ spaceId, session, projectId, review }: Scope & { projectId: string; review: { id: string; status?: string; card?: Record<string, unknown> } }) {
  const [status, setStatus] = React.useState(review.status ?? "review_required");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  React.useEffect(() => setStatus(review.status ?? "review_required"), [review.status]);
  const card = review.card ?? {};
  const files = Array.isArray(card.files) ? card.files as Array<Record<string, unknown>> : [];
  const settled = ["merged", "revisions_requested", "rejected"].includes(status);
  const decide = async (answer: "merge" | "request_changes" | "reject") => { setBusy(true); setError(""); try { setStatus((await decidePullRequestCard(spaceId, projectId, review.id, answer, session)).status); } catch (cause) { setError(plainError(cause)); } finally { setBusy(false); } };
  return (
    <section className="n-card" aria-label={st("chat.review.label")}>
      <span className="n-line"><strong>{String(card.title ?? st("chat.review.title"))}</strong>{settled && <Pill tone={status === "merged" ? "green" : undefined}>{status === "merged" ? st("chat.review.added") : status === "rejected" ? st("chat.review.turnedDown") : st("chat.review.sentBack")}</Pill>}</span>
      {typeof card.reasoning === "string" && <p style={{ whiteSpace: "pre-wrap" }}>{card.reasoning}</p>}
      {files.length > 0 && <details className="n-details"><summary style={{ minHeight: 28 }}>{st("chat.review.files", { count: files.length })}</summary><ul>{files.slice(0, 30).map((file, index) => <li key={index} className="n-small">{String(file.path ?? "")} <span className="n-grey">{String(file.status ?? st("chat.review.changed"))}</span></li>)}</ul></details>}
      {!settled && <span className="n-card-end"><Button tone="dark" busy={busy} onClick={() => void decide("merge")}>{st("chat.review.addIt")}</Button><Button disabled={busy} onClick={() => void decide("request_changes")}>{st("chat.review.askChanges")}</Button><Button disabled={busy} onClick={() => void decide("reject")}>{st("chat.review.turnDown")}</Button></span>}
      {error && <Note tone="bad">{error}</Note>}
    </section>
  );
}
export function OpenReviews({ spaceId, session, projectId }: Scope & { projectId: string }) {
  const { data, reload } = useLoad(() => listPullRequestCards(spaceId, projectId, session), [spaceId, projectId]);
  React.useEffect(() => { const timer = window.setInterval(() => void reload(), 30_000); return () => window.clearInterval(timer); }, [reload]);
  return data?.length ? <>{data.map((card) => <ReviewCard key={card.id} spaceId={spaceId} session={session} projectId={projectId} review={{ id: card.id, status: card.status, card: card as unknown as Record<string, unknown> }} />)}</> : null;
}

type Citation = NonNullable<NonNullable<Message["metadata"]>["citations"]>[number];
export function Sources({ spaceId, session, projectId, citations }: Scope & { projectId: string; citations: Citation[] }) {
  const [open, setOpen] = React.useState<{ citation: Citation; content?: string; path?: string[]; error?: string } | null>(null);
  const show = async (citation: Citation) => {
    setOpen({ citation });
    try {
      const found = await resolveCitation(spaceId, projectId, citation, session);
      setOpen({ citation, content: found.content, ...(found.citation.heading_path ? { path: found.citation.heading_path } : {}) });
      window.dispatchEvent(new CustomEvent("naelao:citation-open", { detail: { ordinal: citation.ordinal } }));
    } catch (cause) { setOpen({ citation, error: plainError(cause, st("chat.sources.unavailable")) }); }
  };
  return (
    <span className="n-line" aria-label={st("chat.sources.label")} style={{ gap: 4 }}>{[...citations].sort((a, b) => a.ordinal - b.ordinal).map((citation) => <button key={citation.identity} type="button" className="n-pill" style={{ border: 0 }} onClick={() => void show(citation)}>{citation.ordinal} {citation.label ?? st("chat.sources.one")}</button>)}
      {open && <Dialog wide title={open.citation.label ?? st("chat.sources.numbered", { number: open.citation.ordinal })} onClose={() => setOpen(null)}>{open.path?.length ? <span className="n-grey n-small">{open.path.join(" / ")}</span> : null}{open.error ? <Note tone="bad">{open.error}</Note> : open.content === undefined ? <span className="n-grey">{st("chat.loading")}</span> : <div style={{ whiteSpace: "pre-wrap", lineHeight: 1.55 }}>{open.content}</div>}<div className="n-dialog-end"><Button onClick={() => setOpen(null)}>{st("chat.close")}</Button></div></Dialog>}
    </span>
  );
}

/** Something went wrong mid-run. Continue picks up from the last finished step and repeats nothing. */
export function UnfinishedCard({ spaceId, session, sessionId, run, onContinued, onDismissed }: Scope & { sessionId: string; run: InterruptedRun; onContinued: (runId: string) => void; onDismissed: () => void }) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const answer = async (action: "continue" | "dismiss") => {
    setBusy(true); setError("");
    try {
      const result = await resolveInterruptedRun(spaceId, sessionId, run.run_id, action, session);
      if (action === "continue" && result.run_id) onContinued(result.run_id); else onDismissed();
    } catch (cause) { setError(plainError(cause)); setBusy(false); }
  };
  // The server words its explanation in English; other languages get the catalog's sentence when there is one.
  const worded = userFacingErrorMessage(run.reason, run.failure_kind);
  const explanation = currentLocale() !== "en" && worded !== run.reason ? worded : run.explanation ?? worded;
  return (
    <div className="n-card"><span className="n-line"><Ring state="failed" /><strong>{run.failure_kind === "user_cancelled" ? t("stop.stopped") : t("stop.unfinished")}</strong></span>
      <p>{explanation}</p>
      {run.steps_completed > 0 && <span className="n-grey">{t("stop.stepsDone", { count: run.steps_completed })}</span>}
      <span className="n-card-end"><Button tone="dark" busy={busy} onClick={() => void answer("continue")}>{run.failure_kind === "plan_quota_exhausted" ? t("stop.afterReset") : run.clears_on_its_own ? t("stop.tryNow") : t("stop.continue")}</Button><Button disabled={busy} onClick={() => void answer("dismiss")}>{t("stop.leave")}</Button></span>
      {error && <Note tone="bad">{error}</Note>}
    </div>
  );
}

/** Another bot was asked for help. Opens to read what they said to each other. */
export function HandoffCard({ spaceId, session, title, sessionId, request, reply }: Scope & { title: string; sessionId?: string | null | undefined; request?: Message | undefined; reply?: Message | undefined }) {
  const [messages, setMessages] = React.useState<Message[] | null>(request ? [request, ...(reply ? [reply] : [])] : null);
  const [error, setError] = React.useState("");
  const nameOf = (message: Message) => message.metadata?.assistant_delegation || message.author_type === "assistant" || (!message.author_id && message.role === "user") ? st("chat.handoff.spaceBot") : agentDisplayName(message.author_id ?? message.agent_id);
  return (
    <details className="n-card n-details" style={{ padding: "4px 14px" }} onToggle={(event) => { if (event.currentTarget.open && !messages && sessionId) getMessages(spaceId, sessionId, session).then(setMessages).catch(() => setError(st("chat.handoff.loadFailed"))); }}>
      <summary><Icon name="helpers" />{title}</summary>
      <div className="n-stack" style={{ paddingBottom: 10 }}>{error ? <Note tone="bad">{error}</Note> : messages ? messages.map((message) => <div key={message.id}><span className="n-small n-grey">{nameOf(message)}</span><Markdown text={message.content} /></div>) : <span className="n-grey">{sessionId ? st("chat.loading") : st("chat.handoff.none")}</span>}
        {request && !reply && <span className="n-grey">{request.metadata?.assistant_delegation?.awaiting_reply === false ? st("chat.handoff.noReplyAsked") : st("chat.handoff.noReply")}</span>}</div>
    </details>
  );
}

export type AppCardView = { title: string; body?: string; tone?: "neutral" | "success" | "warning" | "danger"; layout?: "summary" | "list" | "table" | "progress"; fields?: Array<{ label: string; value: string }>; items?: Array<{ title: string; detail?: string; status?: "pending" | "running" | "complete" | "blocked" | "failed" }>; progress?: number };
/** A small card an installed app put in the chat. */
export function AppCard({ view }: { view: AppCardView }) {
  return (
    <section className="n-card" aria-label={view.title}>
      <span className="n-line"><strong>{view.title}</strong>{view.tone && view.tone !== "neutral" ? <Pill tone={view.tone === "success" ? "green" : view.tone === "warning" ? "orange" : "red"}>{view.tone === "success" ? st("chat.app.good") : view.tone === "warning" ? st("chat.app.check") : st("chat.app.problem")}</Pill> : null}</span>
      {view.body && <p style={{ whiteSpace: "pre-wrap" }}>{view.body}</p>}
      {view.layout === "progress" && view.progress !== undefined && <Bar value={view.progress} label={st("chat.app.percentDone", { percent: view.progress })} />}
      {view.fields?.length ? <dl className="n-params">{view.fields.map((field, index) => <React.Fragment key={index}><dt>{field.label}</dt><dd>{field.value}</dd></React.Fragment>)}</dl> : null}
      {view.items?.length ? <ol className="n-rows">{view.items.map((item, index) => <li key={index} className="n-line" style={{ padding: "8px 0", flexWrap: "nowrap" }}>{item.status && <Ring size={14} state={item.status === "complete" ? "done" : item.status === "failed" ? "failed" : item.status === "running" ? "running" : "waiting"} />}<span style={{ flex: 1 }}>{item.title}</span>{item.detail && <span className="n-grey">{item.detail}</span>}</li>)}</ol> : null}
    </section>
  );
}

/** The plan or credits stopped the run. */
export function LimitDialog({ code, message, support, onPlan, onClose }: { code: string; message: string; support?: string | null | undefined; onPlan: () => void; onClose: () => void }) {
  const limit = code === "quota_exceeded" || code === "infra_quota_exceeded" || code === "insufficient_credits";
  return <Dialog title={limit ? t("limit.credits") : t("limit.paused")} onClose={onClose}><p className="n-lead">{message}</p>{support && <p className="n-small n-grey">{t("limit.help")} <a className="n-link" href={support}>{t("notice.support")}</a></p>}<div className="n-dialog-end"><Button size="big" onClick={onClose}>{t("common.notNow")}</Button><Button size="big" tone="dark" onClick={onPlan}>{t("limit.plan")}</Button></div></Dialog>;
}

export function useCopy() {
  const { say } = useFeedback();
  return React.useCallback((text: string) => { navigator.clipboard.writeText(text).then(() => say(t("t.copied")), () => say(t("t.copyFailed"))); }, [say]);
}
