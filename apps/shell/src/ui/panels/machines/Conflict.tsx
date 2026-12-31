"use client";

import { t } from "@/lib/i18n/translator";
import { t as st } from "@/lib/i18n/screens/machines";
import * as React from "react";
import { readWorkerWorkspaceConflictPreview, resolveWorkerWorkspaceConflict, type SessionCredentials, type SubAgentSummary, type WorkerWorkspaceConflictResolutionChange } from "@/lib/api";
import { formatWorkerOutput, type WorkerMergeConflictView, type WorkerMergeResultView } from "@/lib/worker-merge-result";
import { Button, Failed, Field, Input, Loading, More, Note, Pill, Row, Rows, Segment, TextArea, plainError, useFeedback, useLoad } from "../../kit";
import { lineDiff, mayPick, readPreview, settled, whyConflict, type Choice, type Pick, type Versions } from "./conflict";
import { counted, when, words } from "./machines";

export interface ConflictScope { spaceId: string; session: SessionCredentials; sessionId: string; agentId?: string | undefined; projectId: string }

/** Changes a helper made that did not fit into the bot's files by themselves. */
export function HelperChanges({ helper, result, onResolved, ...scope }: ConflictScope & { helper: SubAgentSummary; result: WorkerMergeResultView; onResolved: () => Promise<void> }) {
  const merge = result.workspaceMerge;
  const done = new Map(merge.manualResolutions.map((item) => [item.path, item])), checks = new Map(merge.validationReceipts.map((item) => [item.path, item]));
  const open = merge.conflicts.filter((item) => !done.has(item.path));
  const output = formatWorkerOutput(result.workerOutput);
  return (
    <section aria-label={helper.goal} className="n-stack">
      <Row title={helper.goal} sub={merge.status === "integrated" ? st("machines.changesIn") : merge.status === "manually_resolved" ? st("machines.allSettled") : open.length ? st("machines.toSettle", { files: counted("machines.fileCount", open.length) }) : st("machines.changesNotIn")}><Pill tone={merge.status === "integrated" || merge.status === "manually_resolved" ? "green" : "orange"}>{merge.status === "integrated" || merge.status === "manually_resolved" ? st("machines.added") : st("machines.toCheck")}</Pill></Row>
      {open.map((conflict, index) => { const check = checks.get(conflict.path); return (
        <React.Fragment key={`${conflict.path}:${conflict.otherPath ?? ""}:${index}`}>
          {check && <Note tone={check.status === "passed" ? "good" : "warn"}>{st(check.publicationStatus === "published" ? check.status === "passed" ? "machines.passedIn" : check.status === "failed" ? "machines.failedIn" : "machines.unclearIn" : check.status === "passed" ? "machines.passedOut" : check.status === "failed" ? "machines.failedOut" : "machines.unclearOut", { path: conflict.path })}{check.reason ? ` ${words(check.reason)}.` : ""}</Note>}
          {!check && <Editor {...scope} workerId={helper.id} conflict={conflict} onResolved={onResolved} />}
        </React.Fragment>); })}
      {merge.omitted > 0 && <span className="n-grey">{st("machines.andMore", { files: counted("machines.fileCount", merge.omitted) })}</span>}
      <More title={st("machines.details")}>
        {result.modifiedFiles.length > 0 && <Rows label={st("machines.helperSays")}>{result.modifiedFiles.map((path) => <Row key={path} title={path} />)}</Rows>}
        {[...done.values()].length > 0 && <Rows label={st("machines.settledByPerson")}>{[...done.values()].map((item) => <Row key={item.path} title={item.paths.join(", ")} sub={[when(item.completedAt), st("machines.versionN", { revision: item.revision }), item.deletedPaths.length ? st("machines.deletedPaths", { paths: item.deletedPaths.join(", ") }) : "", item.copiedVersions.map((copy) => copy.from === "target" ? st("machines.keptFromBot", { path: copy.path }) : st("machines.keptFromHelper", { path: copy.path })).join(", "), item.validation ? st("machines.testStatus", { status: item.validation.status }) : ""].filter(Boolean).join(", ")} />)}</Rows>}
        {merge.validationReceipts.length > 0 && <Rows label={st("machines.tests")}>{merge.validationReceipts.map((item, index) => <Row key={`${item.executionId}:${index}`} title={item.paths.join(", ")} sub={[when(item.completedAt), st("machines.durationSeconds", { seconds: (item.durationMs / 1000).toFixed(1) }), st("machines.versionOn", { revision: item.revision, branch: item.branch, target: item.targetRevision }), item.manifestHash.slice(0, 12), item.publicationStatus ? words(item.publicationStatus) : "", item.reason ? words(item.reason) : ""].filter(Boolean).join(", ")}><Pill tone={item.status === "passed" ? "green" : "red"}>{words(item.status)}</Pill></Row>)}</Rows>}
        {merge.conflicts.length > 0 && <Rows label={st("machines.fileMarks")}>{merge.conflicts.map((item, index) => <Row key={index} title={item.path} sub={st("machines.marks", { base: mark(item.baseHash), target: mark(item.targetHash), helper: mark(item.sourceHash) })} />)}</Rows>}
        {output && <pre className="n-pre">{output.slice(0, 8000)}{output.length > 8000 ? "…" : ""}</pre>}
        {helper.workspace_branch && <span className="n-small n-grey">{st("machines.helperCopy", { branch: helper.workspace_branch })}</span>}
      </More>
    </section>
  );
}
const mark = (hash: string | null) => hash ? hash.slice(0, 12) : st("machines.none");

function Editor({ spaceId, session, sessionId, agentId, projectId, workerId, conflict, onResolved }: ConflictScope & { workerId: string; conflict: WorkerMergeConflictView; onResolved: () => Promise<void> }) {
  const { say } = useFeedback();
  const [typedOther, setTypedOther] = React.useState("");
  const [picked, setPicked] = React.useState<string | undefined>();
  const [choices, setChoices] = React.useState<Record<string, Choice | undefined>>({});
  const [test, setTest] = React.useState("");
  // Once sent, the same request is sent again until there is an answer, so nothing goes in twice.
  const [sent, setSent] = React.useState<{ key: string; changes: WorkerWorkspaceConflictResolutionChange[]; test: string } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState("");
  const other = conflict.otherPath ?? picked;
  const scope = { sessionId, ...(agentId ? { agentId } : {}), projectId };
  const { data, error, reload } = useLoad(async () => { setChoices({}); setSent(null); setProblem(""); return readPreview((await readWorkerWorkspaceConflictPreview(spaceId, workerId, session, { ...scope, path: conflict.path, ...(other ? { pairedPath: other } : {}) })).preview, conflict.path, other); }, [spaceId, workerId, session, sessionId, agentId, projectId, conflict.path, other], { live: false });
  if (!data) return error ? <Failed onRetry={() => void reload()}>{conflict.path}: {error}</Failed> : <Loading rows={2} />;
  const changes = settled(data.versions, choices), fixed = busy || sent !== null;
  const publish = async () => {
    const request = sent ?? (changes ? { key: crypto.randomUUID(), changes, test: test.trim() } : null);
    const first = request?.changes.find((change) => change.path === conflict.path);
    if (!request || !first) return;
    setSent(request); setBusy(true); setProblem("");
    try {
      await resolveWorkerWorkspaceConflict(spaceId, workerId, session, { ...scope, path: conflict.path, expectedTargetHash: first.expectedTargetHash, expectedSourceHash: first.expectedSourceHash, content: first.content, ...(first.copyFrom ? { copyFrom: first.copyFrom } : {}), ...(request.changes.length > 1 ? { changes: request.changes } : {}), idempotencyKey: request.key, validationCommand: request.test });
      say(t("t.testPassed"));
    } catch (cause) { setProblem(plainError(cause, st("machines.putInFailed"))); setBusy(false); return; }
    setBusy(false);
    await onResolved();
  };
  return (
    <div className="n-stack" style={{ borderInlineStart: "1.5px solid var(--line)", paddingInlineStart: 14 }}>
      <span><strong style={{ overflowWrap: "anywhere" }}>{other ? st("machines.pathAndOther", { path: conflict.path, other }) : conflict.path}</strong><br /><span className="n-grey">{whyConflict(conflict.reason)}.{other ? ` ${st("machines.deleteOneOfTwo")}` : ""}</span></span>
      {data.blocked ? <Note tone="warn">{data.blocked}</Note> : <>
        {data.versions.map((item) => <FileChoice key={item.path} item={item} named={data.versions.length > 1} choice={choices[item.path]} disabled={fixed} onChange={(choice) => setChoices((now) => ({ ...now, [item.path]: choice }))} />)}
        <Field label={st("machines.testFirst")} hint={st("machines.testHint")}><Input value={sent?.test ?? test} maxLength={256} placeholder="pnpm test" disabled={fixed} onChange={(event) => setTest(event.target.value)} /></Field>
      </>}
      {!conflict.otherPath && conflict.reason === "delete_edit_or_path_collision" && <More title={st("machines.wasRenamed")}>
        <span className="n-line"><span style={{ flex: "1 1 200px" }}><Input aria-label={st("machines.newName")} placeholder="src/new-name.ts" maxLength={512} value={typedOther} disabled={fixed} onChange={(event) => setTypedOther(event.target.value)} /></span><Button tone="line" disabled={fixed || !typedOther.trim() || typedOther.trim() === conflict.path} onClick={() => setPicked(typedOther.trim())}>{st("machines.lookBoth")}</Button>{picked && <Button disabled={fixed} onClick={() => { setPicked(undefined); setTypedOther(""); }}>{st("machines.onlyThis")}</Button>}</span>
      </More>}
      {problem && <Note tone="bad">{problem}</Note>}
      {!data.blocked && <span className="n-line"><Button tone="dark" busy={busy} disabled={!sent && (!changes || !test.trim())} onClick={() => void publish()}>{sent ? st("machines.tryAgain") : st("machines.testPutIn")}</Button>{sent && !busy && <Button onClick={() => { setSent(null); setProblem(""); }}>{st("machines.changeIt")}</Button>}</span>}
    </div>
  );
}

function FileChoice({ item, named, choice, disabled, onChange }: { item: Versions; named: boolean; choice: Choice | undefined; disabled: boolean; onChange: (choice: Choice) => void }) {
  const sides: Array<{ value: Pick; label: string }> = [
    ...(mayPick(item, "target") ? [{ value: "target" as const, label: st("machines.theBots") }] : []), ...(mayPick(item, "worker") ? [{ value: "worker" as const, label: st("machines.theHelpers") }] : []), { value: "own", label: st("machines.myOwn") }, { value: "delete", label: st("machines.deleteIt") }];
  const before = item.target.content ?? "";
  const pick = (next: Pick) => { if (!disabled) onChange({ pick: next, text: choice?.text || (choice?.pick === "worker" ? item.worker.content : item.target.content ?? item.worker.content) || "" }); };
  const after = choice?.pick === "own" ? choice.text : choice?.pick === "delete" ? "" : choice ? item[choice.pick].content : item.worker.content;
  return (
    <div className="n-stack" style={{ gap: 8 }}>
      <span className="n-line">{named && <span className="n-row-text" style={{ overflowWrap: "anywhere" }}>{item.path}</span>}<Segment label={st("machines.whichPath", { path: item.path })} value={choice?.pick ?? "" as Pick} options={sides} onChange={pick} /></span>
      {choice?.pick === "own" && <TextArea aria-label={st("machines.yourVersion", { path: item.path })} rows={10} maxLength={65_536} spellCheck={false} disabled={disabled} value={choice.text} style={{ fontFamily: "ui-monospace, Menlo, monospace", fontSize: 12 }} onChange={(event) => onChange({ pick: "own", text: event.target.value })} />}
      {after === null ? <span className="n-grey">{st("machines.noTextShown")}</span> : <Diff before={before} after={after} label={choice ? st("machines.whatChanges", { path: item.path }) : st("machines.helperChanged", { path: item.path })} />}
    </div>
  );
}

export function Diff({ before, after, label }: { before: string; after: string; label: string }) {
  const lines = React.useMemo(() => lineDiff(before, after), [before, after]);
  if (lines.every((line) => line.kind === "skip")) return <span className="n-grey">{st("machines.nothingChanges")}</span>;
  return <pre className="n-pre" aria-label={label} style={{ maxHeight: 320, overflow: "auto" }}>{lines.map((line, index) => line.kind === "skip" ? <div key={index} className="n-grey">⋯</div> : <div key={index} style={line.kind === "same" ? undefined : { color: line.kind === "new" ? "var(--ring-done)" : "var(--ring-fail)" }}>{line.kind === "new" ? "+ " : line.kind === "gone" ? "- " : "  "}{line.text}</div>)}</pre>;
}
