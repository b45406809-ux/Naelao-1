"use client";

// Encrypted copies of a whole Space, merging one back in, and moving them to a new lock.

import { t } from "@/lib/i18n/screens/people";
import { dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import { applySpaceArchiveRestore, exportSpaceArchive, getSpaceDataOps, previewSpaceArchiveRestore, resumeArchiveRewrap, startArchiveRewrap, type ArchiveRewrapJob, type SpaceArchiveRestorePreview } from "@/lib/api";
import { clearPendingSpaceArchiveExportRequest, getOrCreateSpaceArchiveExportRequest, readPendingSpaceArchiveExportRequest } from "@/lib/archive-export-request";
import { Button, Dialog, Failed, Loading, More, Note, Row, Rows, useFeedback, useLoad } from "../../kit";
import { shortDate } from "../work/format";
import { total } from "./data-logic";
import { Problem, useAct, type Scope } from "./parts";

const size = (bytes: number) => bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000)).toLocaleString(dateLocale())} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;

const nf = (n: number) => n.toLocaleString(dateLocale());
const counted = (key: "people.data.entries" | "people.safe.objects" | "people.safe.appEntries" | "people.safe.documents", n: number) => t(key, { count: n, n: nf(n) });

export function SafeCopies({ spaceId, session }: Scope) {
  const { confirm } = useFeedback();
  const { busy, error, act } = useAct();
  const { data, error: failed, reload } = useLoad(() => getSpaceDataOps(spaceId, session), [spaceId]);
  const [review, setReview] = React.useState<SpaceArchiveRestorePreview | null>(null), [result, setResult] = React.useState("");
  const [waiting, setWaiting] = React.useState(false);
  React.useEffect(() => { try { setWaiting(Boolean(readPendingSpaceArchiveExportRequest(sessionStorage, spaceId, session.endUserId))); } catch { setWaiting(false); } }, [spaceId, session.endUserId]);
  if (failed) return <Failed onRetry={() => void reload()}>{t("people.safe.failed")}</Failed>;
  if (!data) return <Loading rows={2} />;

  const make = () => act("make", async () => {
    // The request keeps its number until the server confirms, so a lost answer never makes a second copy.
    const id = getOrCreateSpaceArchiveExportRequest(sessionStorage, spaceId, session.endUserId);
    setWaiting(true); setResult("");
    await exportSpaceArchive(spaceId, session, id);
    try { clearPendingSpaceArchiveExportRequest(sessionStorage, spaceId, session.endUserId); setWaiting(false); } catch { /* asking again returns the same copy */ }
    setResult(t("people.safe.made"));
    await reload();
  });
  const restore = (archive: string, preview: string) => act("restore", async () => {
    setResult("");
    try {
      const done = await applySpaceArchiveRestore(spaceId, session, archive, preview);
      setReview(null);
      const access = total(done.safety_actions.owner_managed_grant_rows_not_restored);
      setResult([t("people.safe.restored", { entries: counted("people.data.entries", total(done.restored_counts)), files: counted("people.safe.objects", done.restored_object_count) }), access ? t("people.safe.accessLeft", { count: access, n: nf(access) }) : "", t("people.safe.tasksWait")].filter(Boolean).join(" "));
    } finally { await reload(); }
  });
  const lock = (job?: string) => confirm({ title: t("people.safe.lockTitle"), text: t("people.safe.lockText"), yes: t("people.safe.start"), run: async () => { await act("lock", async () => {
    setResult("");
    let latest: ArchiveRewrapJob | null = null;
    try {
      const id = job ?? (await startArchiveRewrap(spaceId, session)).job_id;
      for (let step = 0; step < 100; step++) { latest = await resumeArchiveRewrap(spaceId, session, id); if (latest.status !== "active") break; }
    } finally { await reload(); }
    setResult(latest?.status === "completed" ? t("people.safe.lockDone", { count: latest.rewrapped_count, n: nf(latest.rewrapped_count) }) : t("people.safe.paused"));
  }); } });

  const copies = data.archives.filter((item) => item.status === "verified"), stuck = data.restores.filter((item) => item.status === "partial" || item.status === "restoring"), jobs = data.rewrap_jobs.filter((job) => job.status !== "completed");
  const safety = review?.safety_actions, blocked = safety?.would_insert_active_tasks_blocked_for_human_intervention ?? 0;
  return (
    <div className="n-stack">
      <p className="n-grey">{t("people.safe.intro")}</p>
      <div><Button size="small" tone="line" busy={busy === "make"} onClick={() => void make()}>{waiting ? t("people.safe.goOnCopy") : t("people.safe.makeCopy")}</Button></div>
      <Problem>{error}</Problem>
      {result ? <Note tone="good">{result}</Note> : null}
      {copies.length ? <Rows>{copies.map((copy) => <Row key={copy.archive_id} title={t(copy.kind === "full" ? "people.safe.wholeSpace" : "people.safe.oldChats", { date: shortDate(copy.created_at) })} sub={[size(copy.plaintext_bytes), copy.coverage ? `${counted("people.data.entries", copy.coverage.spaceRows)}, ${counted("people.safe.objects", copy.coverage.capturedObjects)}` : ""].filter(Boolean).join(", ")}>
        <Button size="small" busy={busy === copy.archive_id} onClick={() => void act(copy.archive_id, async () => { setResult(""); setReview(await previewSpaceArchiveRestore(spaceId, session, copy.archive_id)); })}>{t("people.safe.putBack")}</Button></Row>)}</Rows> : <p className="n-grey">{t("people.safe.noCopies")}</p>}
      {stuck.map((item) => <Note key={item.id} tone="warn">{t("people.safe.stopped", { date: shortDate(copies.find((copy) => copy.archive_id === item.archive_id)?.created_at ?? item.restored_at) })} <Button size="small" busy={busy === "restore"} onClick={() => void restore(item.archive_id, item.id)}>{t("people.safe.goOn")}</Button></Note>)}
      <More title={t("people.safe.changeLock")} open={jobs.length > 0}><div className="n-stack"><p className="n-grey">{t("people.safe.changeLockText")}</p>
        <div className="n-line">{jobs.length ? jobs.map((job) => <Button key={job.job_id} size="small" tone="line" busy={busy === "lock"} onClick={() => lock(job.job_id)}>{t("people.safe.goOnDone", { n: job.rewrapped_count })}</Button>) : <Button size="small" tone="line" disabled={!copies.length} busy={busy === "lock"} onClick={() => lock()}>{t("people.safe.moveCopies")}</Button>}</div></div></More>
      {review ? <Dialog title={t("people.safe.dialogTitle")} onClose={() => setReview(null)}><div className="n-stack">
        <p>{t("people.safe.dialogText")}</p>
        <Rows>
          <Row title={t("people.safe.toAdd", { entries: counted("people.data.entries", total(review.row_merge.would_insert)) })} sub={t("people.safe.hereAlready", { n: nf(total(review.row_merge.would_skip_by_constraints)) })} />
          <Row title={t("people.safe.toBringBack", { items: counted("people.safe.objects", review.object_restore_required_count) })} sub={t("people.safe.checked", { files: counted("people.safe.objects", review.object_references_verified) })} />
          {review.micro_app_data ? <Row title={t("people.safe.toAdd", { entries: counted("people.safe.appEntries", review.micro_app_data.would_insert_rows) })} sub={t("people.safe.hereAlready", { n: nf(review.micro_app_data.would_preserve_rows) })} /> : null}
          {review.knowledge_data ? <Row title={t("people.safe.toBringBack", { items: counted("people.safe.documents", review.knowledge_data.documents.willRestore) })} sub={review.knowledge_data.documents.requiresReindex ? t("people.safe.reindex") : null} /> : null}
          {review.project_runtime_settings ? <Row title={t("people.safe.computers", { count: review.project_runtime_settings.will_restore.main_runtime_profile, n: nf(review.project_runtime_settings.will_restore.main_runtime_profile) })} /> : null}
        </Rows>
        <p className="n-grey">{blocked ? `${t("people.safe.willWait", { count: blocked, n: nf(blocked) })} ` : ""}{t("people.safe.signalsOff")}</p>
        <Problem>{error}</Problem>
        <div className="n-dialog-end"><Button size="big" onClick={() => setReview(null)}>{t("people.cancel")}</Button><Button size="big" tone="dark" busy={busy === "restore"} onClick={() => void restore(review.archive_id, review.preview_id)}>{t("people.safe.putItBack")}</Button></div></div></Dialog> : null}
    </div>
  );
}
