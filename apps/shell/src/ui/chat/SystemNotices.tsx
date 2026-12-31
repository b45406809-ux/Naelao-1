// 11.G15: what the chat itself tells the person (safety blocks, errors, progress, unsent messages), from the catalog.

import * as React from "react";
import { currentLocale, t } from "@/lib/i18n/translator";
import { splitErrorRef } from "@/lib/user-facing-errors";
import { Note, Ring } from "../kit";
import { liveStepStatus } from "./message-helpers";
import type { useChatEngine } from "./useChatEngine";

type Engine = ReturnType<typeof useChatEngine>;

export function LiveStatus({ engine, bot }: { engine: Engine; bot: string }) {
  const { retryStatus, projectQueued, selfHealStatus } = engine;
  // Step labels come from the server in English.
  const working = () => currentLocale() === "en" ? `${bot} ${liveStepStatus(engine.planSteps.map((step) => step.label))}` : t("status.working", { bot });
  return (
    <>
      {engine.isLoading && <span className="n-status" data-testid="chat-live-status"><Ring state={retryStatus || projectQueued ? "waiting" : "running"} />{retryStatus ? t("status.retrying", { attempt: retryStatus.attempt, max: retryStatus.max }) : projectQueued ? t("status.queued") : working()}</span>}
      {selfHealStatus && <span className="n-status"><Ring state="waiting" />{t(selfHealStatus.mode === "fixing" ? "status.fixing" : "status.waitingRoom", { bot, attempt: selfHealStatus.attempt, max: selfHealStatus.max })}</span>}
    </>
  );
}

export function ProblemNote({ error, supportContact }: { error: string | null; supportContact?: string | null | undefined }) {
  if (!error) return null;
  const problem = splitErrorRef(error);
  const guarded = error === "destructive_mutation_denied" ? t("safety.destructive") : error === "egress_dlp_blocked" ? t("safety.egress") : null;
  return (
    <Note tone={guarded ? "warn" : "bad"}>{guarded ?? problem.text}{problem.ref && !guarded && <small data-testid="error-ref" className="n-grey" style={{ display: "block" }}>{t("notice.ref", { ref: problem.ref })}</small>}
      {supportContact && /credit|subscri|quota|402/.test(error) && <> <a className="n-link" href={supportContact}>{t("notice.support")}</a></>}</Note>
  );
}

/** Messages waiting their turn, not sent, or a file that did not go up. */
export function SendNotices({ engine, bot }: { engine: Engine; bot: string }) {
  return (
    <>
      {engine.queued.length > 0 && <span className="n-status">{t("queue.waiting", { count: engine.queued.length, bot })}<button type="button" className="n-link" onClick={engine.clearQueued}>{t("queue.clear")}</button></span>}
      {engine.unsent.map((entry) => <span key={entry.id} className="n-status" role="status" data-testid="unsent-message"><span dir="auto" style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t(entry.runDispatched ? "outbox.notConfirmed" : "outbox.notSent", { text: entry.text || t("outbox.files") })}</span><button type="button" className="n-link" disabled={engine.isLoading} onClick={() => engine.retrySend(entry.id)}>{t("outbox.retry")}</button><button type="button" className="n-link" onClick={() => engine.discardSend(entry.id)}>{t("outbox.discard")}</button></span>)}
      {engine.uploadNotice && <span className="n-status" role="status"><span>{engine.uploadNotice}</span><button type="button" className="n-link" onClick={() => engine.setUploadNotice(null)}>{t("common.ok")}</button></span>}
    </>
  );
}
