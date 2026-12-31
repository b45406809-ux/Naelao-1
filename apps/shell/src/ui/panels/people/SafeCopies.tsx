"use client";

// Encrypted copies of a whole Space, merging one back in, and moving them to a new lock.

import { dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import { applySpaceArchiveRestore, exportSpaceArchive, getSpaceDataOps, previewSpaceArchiveRestore, resumeArchiveRewrap, startArchiveRewrap, type ArchiveRewrapJob, type SpaceArchiveRestorePreview } from "@/lib/api";
import { clearPendingSpaceArchiveExportRequest, getOrCreateSpaceArchiveExportRequest, readPendingSpaceArchiveExportRequest } from "@/lib/archive-export-request";
import { Button, Dialog, Failed, Loading, More, Note, Row, Rows, useFeedback, useLoad } from "../../kit";
import { count, shortDate } from "../work/format";
import { total } from "./data-logic";
import { Problem, useAct, type Scope } from "./parts";

const size = (bytes: number) => bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000)).toLocaleString(dateLocale())} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;

export function SafeCopies({ spaceId, session }: Scope) {
  const { confirm } = useFeedback();
  const { busy, error, act } = useAct();
  const { data, error: failed, reload } = useLoad(() => getSpaceDataOps(spaceId, session), [spaceId]);
  const [review, setReview] = React.useState<SpaceArchiveRestorePreview | null>(null), [result, setResult] = React.useState("");
  const [waiting, setWaiting] = React.useState(false);
  React.useEffect(() => { try { setWaiting(Boolean(readPendingSpaceArchiveExportRequest(sessionStorage, spaceId, session.endUserId))); } catch { setWaiting(false); } }, [spaceId, session.endUserId]);
  if (failed) return <Failed onRetry={() => void reload()}>The safe copies did not load.</Failed>;
  if (!data) return <Loading rows={2} />;

  const make = () => act("make", async () => {
    // The request keeps its number until the server confirms, so a lost answer never makes a second copy.
    const id = getOrCreateSpaceArchiveExportRequest(sessionStorage, spaceId, session.endUserId);
    setWaiting(true); setResult("");
    await exportSpaceArchive(spaceId, session, id);
    try { clearPendingSpaceArchiveExportRequest(sessionStorage, spaceId, session.endUserId); setWaiting(false); } catch { /* asking again returns the same copy */ }
    setResult("The copy is made and checked.");
    await reload();
  });
  const restore = (archive: string, preview: string) => act("restore", async () => {
    setResult("");
    try {
      const done = await applySpaceArchiveRestore(spaceId, session, archive, preview);
      setReview(null);
      const access = total(done.safety_actions.owner_managed_grant_rows_not_restored);
      setResult(`${count(total(done.restored_counts), "entry", "entries")} and ${count(done.restored_object_count, "file")} put back or checked.${access ? ` ${count(access, "access right")} was left out: give access again yourself.` : ""} Unfinished tasks wait for you, and starting signals are off.`);
    } finally { await reload(); }
  });
  const lock = (job?: string) => confirm({ title: "Move the copies to the new lock?", text: "Each copy is locked again with the current key and checked before the old one is removed. Keep the old key in place until this is done.", yes: "Start", run: async () => { await act("lock", async () => {
    setResult("");
    let latest: ArchiveRewrapJob | null = null;
    try {
      const id = job ?? (await startArchiveRewrap(spaceId, session)).job_id;
      for (let step = 0; step < 100; step++) { latest = await resumeArchiveRewrap(spaceId, session, id); if (latest.status !== "active") break; }
    } finally { await reload(); }
    setResult(latest?.status === "completed" ? `Done. ${count(latest.rewrapped_count, "copy", "copies")} moved to the new lock.` : "It paused safely. Go on when you like.");
  }); } });

  const copies = data.archives.filter((item) => item.status === "verified"), stuck = data.restores.filter((item) => item.status === "partial" || item.status === "restoring"), jobs = data.rewrap_jobs.filter((job) => job.status !== "completed");
  const safety = review?.safety_actions, blocked = safety?.would_insert_active_tasks_blocked_for_human_intervention ?? 0;
  return (
    <div className="n-stack">
      <p className="n-grey">A locked copy of this Space: its records, bot files and settings, shared app data and knowledge. It leaves out private app data, connected accounts and what other companies keep.</p>
      <div><Button size="small" tone="line" busy={busy === "make"} onClick={() => void make()}>{waiting ? "Go on with the copy" : "Make a copy now"}</Button></div>
      <Problem>{error}</Problem>
      {result ? <Note tone="good">{result}</Note> : null}
      {copies.length ? <Rows>{copies.map((copy) => <Row key={copy.archive_id} title={`${copy.kind === "full" ? "Whole Space" : "Old chats"}, ${shortDate(copy.created_at)}`} sub={[size(copy.plaintext_bytes), copy.coverage ? `${count(copy.coverage.spaceRows, "entry", "entries")}, ${count(copy.coverage.capturedObjects, "file")}` : ""].filter(Boolean).join(", ")}>
        <Button size="small" busy={busy === copy.archive_id} onClick={() => void act(copy.archive_id, async () => { setResult(""); setReview(await previewSpaceArchiveRestore(spaceId, session, copy.archive_id)); })}>Put back</Button></Row>)}</Rows> : <p className="n-grey">No copies yet.</p>}
      {stuck.map((item) => <Note key={item.id} tone="warn">Putting back the copy of {shortDate(copies.find((copy) => copy.archive_id === item.archive_id)?.created_at ?? item.restored_at)} stopped half way. <Button size="small" busy={busy === "restore"} onClick={() => void restore(item.archive_id, item.id)}>Go on</Button></Note>)}
      <More title="Change the lock" open={jobs.length > 0}><div className="n-stack"><p className="n-grey">Only needed after the key that locks the copies was changed.</p>
        <div className="n-line">{jobs.length ? jobs.map((job) => <Button key={job.job_id} size="small" tone="line" busy={busy === "lock"} onClick={() => lock(job.job_id)}>Go on, {job.rewrapped_count} done</Button>) : <Button size="small" tone="line" disabled={!copies.length} busy={busy === "lock"} onClick={() => lock()}>Move copies to the new lock</Button>}</div></div></More>
      {review ? <Dialog title="Put this copy back?" onClose={() => setReview(null)}><div className="n-stack">
        <p>It adds what is missing and never replaces what is here now.</p>
        <Rows>
          <Row title={`${count(total(review.row_merge.would_insert), "entry", "entries")} to add`} sub={`${total(review.row_merge.would_skip_by_constraints).toLocaleString(dateLocale())} are here already`} />
          <Row title={`${count(review.object_restore_required_count, "file")} to bring back`} sub={`${count(review.object_references_verified, "file")} checked`} />
          {review.micro_app_data ? <Row title={`${count(review.micro_app_data.would_insert_rows, "app entry", "app entries")} to add`} sub={`${review.micro_app_data.would_preserve_rows.toLocaleString(dateLocale())} are here already`} /> : null}
          {review.knowledge_data ? <Row title={`${count(review.knowledge_data.documents.willRestore, "document")} to bring back`} sub={review.knowledge_data.documents.requiresReindex ? "They must be read again before bots can search them" : null} /> : null}
          {review.project_runtime_settings ? <Row title={`Settings of ${count(review.project_runtime_settings.will_restore.main_runtime_profile, "computer")} to bring back`} /> : null}
        </Rows>
        <p className="n-grey">{blocked ? `${count(blocked, "unfinished task")} will wait for your yes. ` : ""}Signals that start work come back switched off. Access that people or bots had is not given again.</p>
        <Problem>{error}</Problem>
        <div className="n-dialog-end"><Button size="big" onClick={() => setReview(null)}>Cancel</Button><Button size="big" tone="dark" busy={busy === "restore"} onClick={() => void restore(review.archive_id, review.preview_id)}>Put it back</Button></div></div></Dialog> : null}
    </div>
  );
}
