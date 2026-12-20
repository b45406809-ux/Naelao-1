"use client";

// Live plan UI in-chat cards: the decision card (approval), the question card and the file card.
// Same endpoints and callbacks as InlineApprovalCard / InlineQuestionCard / InlineArtifactCard;
// new markup matching the boards (bot-colour bordered card, Skip + dark primary pill).

import * as React from "react";
import {
  alwaysApproveAction,
  answerQuestion,
  approveAction,
  getArtifact,
  rejectAction,
  type ArtifactContent,
  type RunPendingApproval,
  type SessionCredentials,
} from "@/lib/api";
import { HtmlPreviewFrame } from "@/components/HtmlPreviewFrame";
import { LiveAvatar, type LiveAuthor } from "./LiveMessage";

/** Phrases for actions whose name does not read as a verb ("Bash.platform_commands" read as
 *  "Space wants to platform commands." on staging, 2026-12-20). */
const ACTION_PHRASES: Record<string, string> = {
  bash: "run shell commands",
  "bash.platform_commands": "run commands",
  "workers.build": "build a one-off helper",
  "workers.delegate": "hand work to a helper",
  "engine.plan_and_delegate_goal": "hand work to helpers",
  "skill.read": "read a skill",
  "browser.navigate": "open a web page",
  "web.search": "search the web",
  "workflow.create": "create a workflow",
  "workflow.run": "run a workflow",
  "workflow.cancel": "cancel a workflow",
  "workflow.retry": "retry a workflow",
  askuser: "ask you a question",
};

const ACTION_VERBS = new Set(["add", "answer", "approve", "build", "call", "cancel", "change", "check", "click", "close", "copy", "create",
  "delete", "download", "draft", "edit", "extract", "fetch", "fill", "find", "get", "install", "list", "move", "navigate", "open", "post",
  "read", "remove", "rename", "reply", "run", "save", "schedule", "search", "see", "send", "set", "share", "sign", "start", "stop",
  "submit", "summarize", "type", "update", "upload", "use", "write", "index", "translate", "transcribe", "compress", "query",
  "inspect", "resume", "retry", "signal", "click", "scroll", "press", "screenshot", "record", "replay", "attach", "pay", "book", "invite"]);

export function humanAction(name: string): string {
  const known = ACTION_PHRASES[name.trim().toLowerCase()];
  if (known) return known;
  const words = name.replace(/^[a-z]+[._:]/i, "").replace(/[._-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim().toLowerCase();
  if (!words) return "take an action";
  return ACTION_VERBS.has(words.split(" ")[0]!) ? words : `use ${words}`;
}

function paramPreview(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}

/** Decision card: the run stopped at a gate and needs a yes or no. */
export function LiveApprovalCard({ spaceId, approval, session, bot, onResolved }: {
  spaceId: string;
  approval: RunPendingApproval;
  session: SessionCredentials;
  bot: LiveAuthor;
  onResolved?: (decision: "approved" | "declined") => void;
}) {
  const [busy, setBusy] = React.useState(false);
  const [resolved, setResolved] = React.useState<"approved" | "declined" | null>(null);
  const [declining, setDeclining] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [always, setAlways] = React.useState<"idle" | "done" | "failed">("idle");
  const [failed, setFailed] = React.useState(false);
  const params = Object.entries(approval.params ?? {}).slice(0, 4);

  const approve = async (alwaysAllow: boolean) => {
    setBusy(true);
    setFailed(false);
    try {
      await approveAction(spaceId, approval.approval_id, session);
      setResolved("approved");
      onResolved?.("approved");
      if (alwaysAllow) {
        try {
          await alwaysApproveAction(spaceId, approval.action_name, session);
          setAlways("done");
        } catch {
          setAlways("failed");
        }
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const decline = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await rejectAction(spaceId, approval.approval_id, reason.trim() || "Declined from chat", session);
      setResolved("declined");
      onResolved?.("declined");
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="lpc-decision" role="group" aria-label={`${bot.name} needs your OK`}>
      <div className="lpc-decision-top">
        <LiveAvatar author={bot} size={28} />
        <div className="lpc-decision-text">
          <strong>{bot.name} wants to {humanAction(approval.action_name)}.</strong>
          {resolved ? null : <span> OK to go ahead?</span>}
          {params.length > 0 && (
            <dl className="lpc-params">
              {params.map(([key, value]) => (
                <React.Fragment key={key}>
                  <dt>{key.replace(/[_-]+/g, " ")}</dt>
                  <dd>{paramPreview(value)}</dd>
                </React.Fragment>
              ))}
            </dl>
          )}
        </div>
      </div>
      {resolved ? (
        <p className="lpc-decision-done">
          {resolved === "approved" ? "Approved. It carries on from here." : "Skipped. It won't do this."}
          {always === "done" && " It won't ask about this again."}
          {always === "failed" && " Only an admin can turn off asking for this."}
        </p>
      ) : declining ? (
        <div className="lpc-decision-why">
          <input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Why skip? (optional)" aria-label="Why skip" disabled={busy} />
          <div className="lpc-decision-buttons">
            <button type="button" className="lpc-btn" onClick={() => setDeclining(false)} disabled={busy}>Back</button>
            <button type="button" className="lpc-btn dark" onClick={() => void decline()} disabled={busy}>{busy ? "…" : "Skip it"}</button>
          </div>
        </div>
      ) : (
        <>
          <div className="lpc-decision-buttons">
            <button type="button" className="lpc-btn" onClick={() => setDeclining(true)} disabled={busy}>Skip</button>
            <button type="button" className="lpc-btn dark" onClick={() => void approve(false)} disabled={busy}>{busy ? "…" : "Approve"}</button>
          </div>
          <button type="button" className="lpc-link" onClick={() => void approve(true)} disabled={busy}>Approve and don't ask again</button>
        </>
      )}
      {failed && <p className="lpc-error" role="alert">That didn't go through. Try again, or answer it in Approvals.</p>}
    </div>
  );
}

/** Question card: the run is waiting for an answer. */
export function LiveQuestionCard({ spaceId, question, session, bot, onAnswered }: {
  spaceId: string;
  question: RunPendingApproval;
  session: SessionCredentials;
  bot: LiveAuthor;
  onAnswered?: () => void;
}) {
  const items = question.questions?.length
    ? question.questions.slice(0, 5)
    : [{ question: question.question ?? "Please provide the missing information.", ...(question.options?.length ? { options: question.options } : {}) }];
  const [answers, setAnswers] = React.useState<string[]>(() => items.map(() => ""));
  const [busy, setBusy] = React.useState(false);
  const [answered, setAnswered] = React.useState(false);
  const [error, setError] = React.useState("");
  const questionId = question.question_id ?? question.approval_id;
  const complete = answers.length === items.length && answers.every((answer) => answer.trim());
  const setAnswer = (index: number, value: string) => setAnswers((current) => current.map((answer, i) => (i === index ? value : answer)));

  const submit = async () => {
    if (!complete || !questionId) return;
    setBusy(true);
    setError("");
    const payload = items.length === 1
      ? (answers[0] ?? "").trim()
      : JSON.stringify(items.map((item, index) => ({ question: item.question, answer: (answers[index] ?? "").trim() })));
    try {
      await answerQuestion(spaceId, questionId, payload, session);
      setAnswered(true);
      onAnswered?.();
    } catch {
      setError("I couldn't send that. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="lpc-decision" role="group" aria-label={`${bot.name} has a question`}>
      <div className="lpc-decision-top">
        <LiveAvatar author={bot} size={28} />
        <div className="lpc-decision-text">
          <strong>{items.length === 1 ? `${bot.name} has a question` : `${bot.name} has ${items.length} questions`}</strong>
        </div>
      </div>
      {answered ? (
        <p className="lpc-decision-done">Thanks. {bot.name} is carrying on.</p>
      ) : (
        <>
          {items.map((item, index) => (
            <div key={`${item.question}-${index}`} className="lpc-question">
              <p>{item.question}</p>
              {item.options?.length ? (
                <div className="lpc-options">
                  {item.options.map((option) => (
                    <button key={option} type="button" aria-pressed={answers[index] === option} onClick={() => setAnswer(index, option)} disabled={busy}>{option}</button>
                  ))}
                </div>
              ) : null}
              <input
                value={answers[index] ?? ""}
                onChange={(event) => setAnswer(index, event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter" && index === items.length - 1) void submit(); }}
                placeholder={item.options?.length ? "Or type an answer" : "Type your answer"}
                aria-label={item.question}
                disabled={busy}
              />
            </div>
          ))}
          <div className="lpc-decision-buttons">
            <button type="button" className="lpc-btn dark" onClick={() => void submit()} disabled={busy || !complete}>{busy ? "…" : "Send answer"}</button>
          </div>
          {error && <p className="lpc-error" role="alert">{error}</p>}
        </>
      )}
    </div>
  );
}

function isHtml(contentType: string | undefined, filename: string): boolean {
  return (contentType ?? "").includes("html") || /\.html?$/i.test(filename);
}

/** File card: something the bot made this turn. Preview opens in place; download keeps it. */
export function LiveFileCard({ spaceId, artifactId, filename, contentType, session }: {
  spaceId: string;
  artifactId: string;
  filename: string;
  contentType?: string;
  session: SessionCredentials;
}) {
  const [detail, setDetail] = React.useState<ArtifactContent | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [open, setOpen] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    getArtifact(spaceId, artifactId, session)
      .then((value) => { if (!cancelled) setDetail(value); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [spaceId, artifactId, session]);

  const html = isHtml(detail?.content_type ?? contentType, detail?.filename ?? filename);
  const kind = html ? "Page" : /\.(md|txt|docx?)$/i.test(filename) ? "Document" : /\.(csv|xlsx?)$/i.test(filename) ? "Sheet" : "File";

  const download = () => {
    if (!detail?.content) return;
    const url = URL.createObjectURL(new Blob([detail.content], { type: detail.content_type || "text/plain" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="lpc-file">
      <div className="lpc-file-row">
        <span className="lpc-file-icon" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round"><path d="M4 2.5h6l4 4v9H4z M10 2.5v4h4" /></svg>
        </span>
        <span className="lpc-file-text">
          <strong>{filename}</strong>
          <small>{failed ? "Couldn't load a preview" : `${kind} · made in this chat`}</small>
        </span>
        <button type="button" className="lpc-chip" onClick={() => setOpen((value) => !value)} aria-expanded={open}>{open ? "Hide" : "Preview"}</button>
        <button type="button" className="lpc-chip" onClick={download} disabled={!detail?.content}>Download</button>
      </div>
      {open && (
        <div className="lpc-file-preview">
          {failed ? (
            <p>Couldn't load this file.</p>
          ) : !detail ? (
            <p>Loading preview…</p>
          ) : detail.too_large || detail.binary || !detail.content ? (
            <p>{detail.binary ? "This file can't be previewed. Download it to open it." : "This file is too large to preview. Download it to open it."}</p>
          ) : html ? (
            <HtmlPreviewFrame html={detail.content} title={filename} height={360} interactive />
          ) : (
            <pre>{detail.content}</pre>
          )}
        </div>
      )}
    </div>
  );
}
