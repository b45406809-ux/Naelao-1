"use client";

import { t, dateLocale } from "@/lib/i18n/translator";
import { t as st } from "@/lib/i18n/screens/machines";
import * as React from "react";
import {
  ApiError, cancelProjectComputeAdmission, captureProjectMainPrivateState, getManagedRuntimeProfile, getModalSandboxOperationStatus, getProjectMainPrivateState, getProjectMainRestartRecipes, getProjectMainRuntimeProfile,
  getSidecarArtifactTransfers, getSidecarRuntimeExecutionProfile, getWorkspaceRetentionPolicy, listContainerInstallations, listProjectComputeAdmissions, listProjectRuntimeBudgetReservations, resetManagedRuntimeProfile,
  restoreProjectMainPrivateState, saveProjectMainPrivateState, saveProjectMainRestartRecipes, saveProjectMainRuntimeProfile, saveSidecarRuntimeExecutionProfile, saveWorkspaceRetentionPolicy,
  type ProjectMainRestartRecipe, type SessionCredentials, type SidecarArtifactTransferReceipt,
} from "@/lib/api";
import { Button, Failed, Field, Input, Loading, More, Note, Pill, Row, Rows, Select, Switch, TextArea, plainError, useFeedback, useLoad } from "../../kit";
import { useAct } from "../bots/parts";
import { containersOf, isProfile, localTime, pathsIn, counted, retentionProblem, runtimeLabel, sizeName, transferState, when, words, type BotContainer } from "./machines";
import { Later } from "./shared";

interface Scope { spaceId: string; botId: string; session: SessionCredentials }

/** Everything technical about the computer one bot works on. */
export function BotRuntime(scope: Scope) {
  return (
    <div className="n-stack" style={{ gap: 0 }}>
      <Later title={st("machines.sizeAndState")}><Main {...scope} /></Later>
      <Later title={st("machines.waitingPlace")}><Queue {...scope} /></Later>
      <Later title={st("machines.creditsAside")}><Holds {...scope} /></Later>
      <Later title={st("machines.privateBackup")}><PrivateFiles {...scope} /></Later>
      <Later title={st("machines.restartNotes")}><Restart {...scope} /></Later>
      <Later title={st("machines.howLongKept")}><Retention {...scope} /></Later>
      <Later title={st("machines.addonPrograms")}><Containers {...scope} /></Later>
      <Later title={st("machines.graphicsHistory")}><Graphics {...scope} /></Later>
    </div>
  );
}

/** Loads one section; a missing right is said plainly instead of as a failure. */
function useSection<T>(load: () => Promise<T>, deps: React.DependencyList): { data: T | null; reload: () => Promise<void>; shown: React.ReactNode } {
  const state = useLoad(async () => {
    try { return { value: await load(), denied: false as const }; } catch (cause) { if (cause instanceof ApiError && cause.status === 403) return { value: null, denied: true as const }; throw cause; }
  }, deps);
  const shown = state.data ? state.data.denied ? <span className="n-grey">{st("machines.ownersSee")}</span> : null : state.error ? <Failed onRetry={() => void state.reload()}>{state.error}</Failed> : <Loading rows={2} />;
  return { data: state.data?.value ?? null, reload: state.reload, shown };
}

function Main({ spaceId, botId, session }: Scope) {
  const { busy, error, act } = useAct();
  const { data, reload, shown } = useSection(() => getProjectMainRuntimeProfile(spaceId, botId, session), [spaceId, botId, session]);
  if (!data) return shown;
  const { runtimeStatus: status, snapshotRetention: copy } = data, hold = status?.budgetReservation;
  const over = !data.allowedProfiles.includes(data.profile);
  return (
    <>
      <Rows>
        <Row title={st("machines.size")} sub={over ? st("machines.overPlan", { text: data.runtimeEnabled ? st("machines.nextStart") : st("machines.computersOff") }) : data.runtimeEnabled ? st("machines.nextStart") : st("machines.computersOff")}>
          <Select aria-label={st("machines.botComputerSize")} value={data.profile} disabled={Boolean(busy)} onChange={(event) => { const profile = event.target.value; if (isProfile(profile)) void act("size", async () => { await saveProjectMainRuntimeProfile(spaceId, botId, session, { profile, expected_version: data.version }); await reload(); }, st("machines.saved")); }}>
            {over && <option value={data.profile}>{sizeName(data.profile)}</option>}{data.allowedProfiles.map((item) => <option key={item} value={item}>{sizeName(item)}</option>)}
          </Select></Row>
        <Row title={st("machines.state")} sub={[status?.lastSeenAt ? st("machines.lastSeen", { time: when(status.lastSeenAt) }) : "", status ? st("machines.startNumber", { number: status.allocationGeneration }) : "", status && !status.liveHealthVerified ? st("machines.asRecorded") : ""].filter(Boolean).join(". ")}><Pill tone={status?.state === "active" ? "green" : undefined}>{runtimeLabel(status?.state)}</Pill></Row>
        {hold && <Row title={st("machines.creditsAside")} sub={hold.expiresAt ? st("machines.until", { time: when(hold.expiresAt) }) : undefined}><span>{words(hold.status)}</span></Row>}
        {copy && <Row title={st("machines.savedCopy")} sub={copy.state === "ttl_elapsed_unverified" ? st("machines.copyExpired", { time: when(copy.expiresAt) }) : copy.state === "erasure_notified" ? st("machines.deletionAsked", { time: when(copy.expiresAt) }) : copy.state === "reference_dropped" ? st("machines.noLongerUsed", { time: when(copy.expiresAt) }) : st("machines.keptUntil", { time: when(copy.expiresAt) })} />}
      </Rows>
      {error && <Note tone="bad">{error}</Note>}
    </>
  );
}

function Queue({ spaceId, botId, session }: Scope) {
  const { confirm, say } = useFeedback();
  const { data, reload, shown } = useSection(() => listProjectComputeAdmissions(spaceId, botId, session), [spaceId, botId, session]);
  if (!data) return shown;
  const rejected = data.rejected ?? [];
  const short = (id: string) => id.slice(0, 12);
  return (
    <>
      {data.admissions.length + data.expired.length + rejected.length === 0 ? <span className="n-grey">{st("machines.nothingWaiting")}</span> : <Rows>
        {data.admissions.map((item) => { const waits = item.status === "waiting_for_capacity"; return (
          <Row key={item.execution_id} title={waits ? item.queue_position !== undefined ? st("machines.waitingNumber", { number: item.queue_position }) : st("machines.waiting") : st("machines.hasPlace")} sub={st("machines.askedJob", { time: when(item.requested_at), job: short(item.execution_id), actor: short(item.actor_id) })}>
            {waits && <Button size="small" tone="line" onClick={() => confirm({ title: st("machines.cancelJobTitle"), text: st("machines.notStarted"), yes: st("machines.cancelIt"), no: st("machines.letWait"), red: true, run: async () => { const result = await cancelProjectComputeAdmission(spaceId, botId, item.execution_id, session); await reload(); say(result.already_finished ? t("t.alreadyFinished") : t("t.cancelled")); } })}>{st("machines.cancel")}</Button>}
          </Row>); })}
        {data.expired.map((item) => <Row key={`old:${item.execution_id}`} title={st("machines.waitedTooLong")} sub={st("machines.gaveUp", { time: when(item.expired_at), job: short(item.execution_id), actor: short(item.actor_id) })} />)}
        {rejected.map((item) => <Row key={`full:${item.execution_id}`} title={st("machines.lineFull")} sub={st("machines.askAgain", { time: when(item.requested_at), job: short(item.execution_id), actor: short(item.actor_id) })} />)}
      </Rows>}
      <span><Button size="small" icon="refresh" onClick={() => void reload()}>{st("machines.lookAgain")}</Button></span>
    </>
  );
}

function Holds({ spaceId, botId, session }: Scope) {
  const { data, reload, shown } = useSection(async () => (await listProjectRuntimeBudgetReservations(spaceId, botId, session)).reservations, [spaceId, botId, session]);
  if (!data) return shown;
  return (
    <>
      {data.length === 0 ? <span className="n-grey">{st("machines.noCreditsAside")}</span> : <Rows>{data.map((item) => (
        <Row key={item.reservationId} title={st("machines.holdTitle", { name: item.runtimeKind === "project_main" ? st("machines.itsComputer") : st("machines.addonId", { id: item.installationId?.slice(0, 12) ?? "" }), count: item.reservedCredits, n: item.reservedCredits.toLocaleString(dateLocale()) })} sub={st("machines.chargedFromUntil", { charged: item.chargedCredits === null ? st("machines.nothingCharged") : counted("machines.creditsCharged", item.chargedCredits), from: when(item.createdAt), to: when(item.expiresAt) })}><span>{words(item.status)}</span></Row>))}</Rows>}
      <span><Button size="small" icon="refresh" onClick={() => void reload()}>{st("machines.lookAgain")}</Button></span>
      <span className="n-small n-grey">{st("machines.selfInstalled")}</span>
    </>
  );
}

function PrivateFiles({ spaceId, botId, session }: Scope) {
  const { confirm, say } = useFeedback();
  const { busy, error, act } = useAct();
  const [text, setText] = React.useState<string | null>(null);
  // Kept until a backup is confirmed, so asking again after a lost answer makes one backup, not two.
  const [request, setRequest] = React.useState<string | null>(null);
  const { data, reload, shown } = useSection(() => getProjectMainPrivateState(spaceId, botId, session), [spaceId, botId, session]);
  if (!data) return shown;
  const paths = pathsIn(text ?? data.paths.join("\n")), changed = paths.join("\n") !== data.paths.join("\n");
  const backup = data.backupAvailability, ready = backup.enabled && data.runtimeEnabled;
  return (
    <>
      <Field label={st("machines.filesToBackUp")} hint={st("machines.filesHint", { path: data.privatePath })}><TextArea rows={3} maxLength={8192} placeholder="settings/preferences.json" value={text ?? data.paths.join("\n")} disabled={Boolean(busy) || request !== null} onChange={(event) => setText(event.target.value)} /></Field>
      {request && !busy && <Note tone="warn">{st("machines.backupNoAnswer")}</Note>}
      {error && <Note tone="bad">{error}</Note>}
      <span className="n-line">
        <Button tone={changed ? "dark" : "line"} busy={busy === "save"} disabled={!changed || request !== null} onClick={() => void act("save", async () => { await saveProjectMainPrivateState(spaceId, botId, session, { paths, expected_version: data.version }); setText(null); await reload(); }, st("machines.saved"))}>{st("machines.saveList")}</Button>
        {data.paths.length > 0 && <Button tone="line" disabled={!ready || changed} onClick={() => confirm({ title: st("machines.backupTitle"), text: backup.enabled ? st("machines.backupTextKept", { files: counted("machines.fileCount", data.paths.length), days: counted("machines.dayCount", backup.retentionDays) }) : st("machines.backupText", { files: counted("machines.fileCount", data.paths.length) }), yes: st("machines.backUp"), run: async () => {
          const id = request ?? crypto.randomUUID(); setRequest(id);
          await captureProjectMainPrivateState(spaceId, botId, session, { request_id: id, expected_version: data.version });
          setRequest(null); await reload(); say(t("t.backedUp"));
        } })}>{st("machines.backUpNow")}</Button>}
      </span>
      <span className="n-small n-grey">{backup.enabled ? `${st("machines.keptForUpTo", { days: counted("machines.dayCount", backup.retentionDays), size: Math.round(backup.quotaBytes / 1_048_576) })}${data.runtimeEnabled ? "" : ` ${st("machines.backupsWait")}`}` : st("machines.backupsOff")}</span>
      {data.backups.length > 0 && <Rows label={st("machines.backups")}>{data.backups.map((item) => (
        <Row key={item.backupId} title={when(item.createdAt)} sub={`${st("machines.backupRow", { files: counted("machines.fileCount", item.fileCount), size: Math.ceil(item.ciphertextBytes / 1024), time: when(item.expiresAt) })}${item.state !== "available" ? `. ${words(item.state)}` : ""}`}>
          <Button size="small" tone="line" disabled={item.state !== "available" || !ready} onClick={() => confirm({ title: st("machines.putBackTitle"), text: st("machines.putBackText"), yes: st("machines.putBack"), run: async () => { const result = await restoreProjectMainPrivateState(spaceId, botId, item.backupId, session); await reload(); say(t("t.filesBack", { count: result.restoredPaths.length, kept: result.preservedPaths.length })); } })}>{st("machines.putBack")}</Button>
        </Row>))}</Rows>}
    </>
  );
}

function Restart({ spaceId, botId, session }: Scope) {
  const { busy, error, setError, act } = useAct();
  const [draft, setDraft] = React.useState<ProjectMainRestartRecipe[] | null>(null);
  const { data, reload, shown } = useSection(() => getProjectMainRestartRecipes(spaceId, botId, session), [spaceId, botId, session]);
  if (!data) return shown;
  const recipes = draft ?? data.recipes;
  const change = (index: number, patch: Partial<ProjectMainRestartRecipe>) => setDraft(recipes.map((item, place) => place === index ? { ...item, ...patch } : item));
  const add = () => { let number = recipes.length + 1; while (recipes.some((item) => item.id === `service-${number}`)) number++; setDraft([...recipes, { id: `service-${number}`, label: "Web service", workingDirectory: ".", argv: ["npm", "run", "start"], manualVerification: "Open the service and see that it answers." }]); };
  const save = () => act("save", async () => {
    try { await saveProjectMainRestartRecipes(spaceId, botId, session, { recipes, expected_version: data.version }); } catch (cause) { throw cause instanceof ApiError && cause.status === 409 ? new Error(st("machines.notesChanged")) : cause; }
    setDraft(null); await reload();
  }, st("machines.saved"));
  return (
    <>
      <span className="n-grey">{st("machines.restartIntro")}</span>
      {recipes.map((item, index) => (
        <More key={index} title={item.label || st("machines.serviceNumber", { number: index + 1 })} open={draft !== null && index >= data.recipes.length}>
          <Field label={st("machines.name")}><Input value={item.label} maxLength={80} onChange={(event) => change(index, { label: event.target.value })} /></Field>
          <Field label={st("machines.shortId")}><Input value={item.id} maxLength={64} onChange={(event) => change(index, { id: event.target.value })} /></Field>
          <Field label={st("machines.folder")} hint={st("machines.insideFiles")}><Input value={item.workingDirectory} maxLength={160} onChange={(event) => change(index, { workingDirectory: event.target.value })} /></Field>
          <Field label={st("machines.command")} hint={st("machines.oneWordLine")}><TextArea rows={4} maxLength={2048} value={item.argv.join("\n")} onChange={(event) => change(index, { argv: event.target.value.split("\n") })} /></Field>
          <Field label={st("machines.howCheck")}><TextArea rows={2} maxLength={240} value={item.manualVerification} onChange={(event) => change(index, { manualVerification: event.target.value })} /></Field>
          <span><Button size="small" tone="line" onClick={() => setDraft(recipes.filter((_, place) => place !== index))}>{st("machines.takeOut")}</Button></span>
        </More>))}
      {error && <Note tone="bad"><span className="n-line">{error}<Button size="small" tone="line" onClick={() => { setDraft(null); setError(""); void reload(); }}>{st("machines.loadAgain")}</Button></span></Note>}
      <span className="n-line"><Button tone="line" icon="plus" disabled={recipes.length >= 10} onClick={add}>{st("machines.addService")}</Button>{draft && <><Button tone="dark" busy={busy === "save"} onClick={() => void save()}>{st("machines.save")}</Button><Button onClick={() => setDraft(null)}>{st("machines.undoChanges")}</Button></>}</span>
    </>
  );
}

function Retention({ spaceId, botId, session }: Scope) {
  const { confirm, say } = useFeedback();
  const { data, reload, shown } = useSection(() => getWorkspaceRetentionPolicy(spaceId, botId, session), [spaceId, botId, session]);
  const [form, setForm] = React.useState<{ days: string; hold: boolean; until: string; reason: string } | null>(null);
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  if (!data) return shown;
  const held = Boolean(data.legalHold && (!data.legalHold.expiresAt || Date.parse(data.legalHold.expiresAt) > Date.now()));
  const now = form ?? { days: String(data.stagingRetentionDays), hold: held, until: localTime(data.legalHold?.expiresAt), reason: "" };
  const set = (patch: Partial<typeof now>) => setForm({ ...now, ...patch });
  const save = async () => {
    await saveWorkspaceRetentionPolicy(spaceId, botId, session, { stagingRetentionDays: Number(now.days), legalHold: now.hold, ...(now.hold && now.until ? { legalHoldExpiresAt: new Date(now.until).toISOString() } : {}), reason: now.reason.trim() });
    setForm(null); await reload(); say(t("t.saved"));
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const wrong = retentionProblem(now.days, now.reason, now.hold ? now.until : "");
    setError(wrong ?? "");
    if (wrong) return;
    if (held && !now.hold) return confirm({ title: st("machines.stopKeepingTitle"), text: st("machines.stopKeepingText"), yes: st("machines.stopKeeping"), red: true, run: save });
    setBusy(true);
    try { await save(); } catch (cause) { setError(plainError(cause)); } finally { setBusy(false); }
  };
  return (
    <form className="n-stack" onSubmit={(event) => void submit(event)}>
      <Field label={st("machines.daysLabel")} hint={st("machines.daysRange")}><Input type="number" min={7} max={3650} step={1} value={now.days} onChange={(event) => set({ days: event.target.value })} /></Field>
      <Row title={st("machines.keepLegal")} sub={st("machines.keepLegalSub")}><Switch label={st("machines.keepLegal")} on={now.hold} onChange={(hold) => set({ hold })} /></Row>
      {now.hold && <Field label={st("machines.untilLabel")} hint={st("machines.noEnd")}><Input type="datetime-local" value={now.until} onChange={(event) => set({ until: event.target.value })} /></Field>}
      {data.legalHold && <span className="n-small n-grey">{data.legalHold.expiresAt ? held ? st("machines.heldOnUntil", { time: when(data.legalHold.expiresAt), reason: data.legalHold.reason }) : st("machines.heldEndedUntil", { time: when(data.legalHold.expiresAt), reason: data.legalHold.reason }) : held ? st("machines.heldOn", { reason: data.legalHold.reason }) : st("machines.heldEnded", { reason: data.legalHold.reason })}</span>}
      {form && <Field label={st("machines.whyChange")} hint={st("machines.whyHint")}><TextArea rows={2} maxLength={500} value={now.reason} onChange={(event) => set({ reason: event.target.value })} /></Field>}
      {error && <Note tone="bad">{error}</Note>}
      {form && <span className="n-line"><Button type="submit" tone="dark" busy={busy} disabled={!now.reason.trim()}>{st("machines.save")}</Button><Button onClick={() => { setForm(null); setError(""); }}>{st("machines.undoChanges")}</Button></span>}
      <span className="n-small n-grey">{st("machines.notCover")}</span>
    </form>
  );
}

function Graphics({ spaceId, botId, session }: Scope) {
  const { data, shown } = useSection(async () => (await getModalSandboxOperationStatus(spaceId, botId, session)).operations, [spaceId, botId, session]);
  if (!data) return shown;
  return data.length === 0 ? <span className="n-grey">{st("machines.noGraphics")}</span> : <Rows>{data.map((item) => (
    <Row key={item.operationId} title={`${when(item.createdAt)}, ${item.region}`} sub={`${st("machines.amountAside", { credits: counted("machines.creditCount", item.reservedCredits) })}, ${item.actualCredits === null ? st("machines.useNotReported") : st("machines.amountUsed", { credits: counted("machines.creditCount", item.actualCredits) })}${item.overrunCredits !== null ? `, ${st("machines.amountOver", { number: item.overrunCredits.toLocaleString(dateLocale()) })}` : ""}${item.errorCode ? `. ${words(item.errorCode)}` : ""}. ${st("machines.changedAt", { time: when(item.updatedAt) })}`}><span>{words(item.state)}</span></Row>))}</Rows>;
}

function Containers(scope: Scope) {
  const { spaceId, botId, session } = scope;
  const [typed, setTyped] = React.useState("");
  const [branch, setBranch] = React.useState("");
  const { data, shown } = useSection(async () => containersOf((await listContainerInstallations(spaceId, session, botId)).installations, botId), [spaceId, botId, session]);
  if (!data) return shown;
  if (data.length === 0) return <span className="n-grey">{st("machines.noAddonProgram")}</span>;
  return (
    <>
      <form className="n-line" onSubmit={(event) => { event.preventDefault(); setBranch(typed.trim()); }}><span style={{ flex: "1 1 200px" }}><Input aria-label={st("machines.workingCopy")} placeholder={st("machines.workingCopyHint")} maxLength={160} value={typed} onChange={(event) => setTyped(event.target.value)} /></span><Button type="submit" tone="line">{st("machines.show")}</Button></form>
      {data.map((item) => <Container key={`${item.installId}:${item.containerId}:${branch}`} {...scope} item={item} branch={branch || undefined} />)}
    </>
  );
}

const TRANSFER = { review: "machines.transferReview", pending: "machines.noAnswerYet", done: "machines.done", failed: "machines.failed" } as const;
function Container({ spaceId, botId, session, item, branch }: Scope & { item: BotContainer; branch: string | undefined }) {
  const { confirm, say } = useFeedback();
  const { busy, error, act } = useAct();
  const { data, reload, shown } = useSection(async () => {
    const [state, limit, moves] = await Promise.allSettled([
      getManagedRuntimeProfile(spaceId, botId, item.installId, item.containerId, session, branch), getSidecarRuntimeExecutionProfile(spaceId, botId, item.installId, item.containerId, session), getSidecarArtifactTransfers(spaceId, botId, item.installId, item.containerId, session, branch),
    ]);
    return { state: state.status === "fulfilled" ? state.value : null, limit: limit.status === "fulfilled" ? limit.value : null, moves: moves.status === "fulfilled" ? moves.value.transfers : null };
  }, [spaceId, botId, session, item.installId, item.containerId, branch]);
  if (!data) return shown;
  const { state, limit, moves } = data;
  const seconds = limit ? [...new Set([1, 5, 10, 15, 30, limit.maxExecutionSeconds, limit.maximumSeconds])].filter((value) => value <= limit.maximumSeconds).sort((a, b) => a - b) : [];
  return (
    <div>
      <Rows label={`${item.name}, ${item.containerId}`}>
        <Row title={st("machines.savedState")} sub={state ? state.enabled ? state.checkpoint_created_at ? st("machines.savedAt", { time: when(state.checkpoint_created_at) }) : st("machines.nothingSaved") : st("machines.savingOff", { text: state.checkpoint_created_at ? st("machines.savedAt", { time: when(state.checkpoint_created_at) }) : st("machines.nothingSaved") }) : st("machines.notKnownNow")}>
          {state && <><span>{state.state === "active" ? st("machines.on") : state.state === "checkpointed" ? st("machines.isSaved") : st("machines.empty")}</span>
            <Button size="small" tone="line" onClick={() => confirm({ title: st("machines.startFreshTitle", { name: item.name }), text: st("machines.startFreshText"), yes: st("machines.startFresh"), red: true, run: async () => { await resetManagedRuntimeProfile(spaceId, botId, item.installId, item.containerId, session, branch); await reload(); say(t("t.startedFresh")); } })}>{st("machines.startFresh")}</Button></>}
        </Row>
        <Row title={st("machines.longestRun")} sub={limit ? st("machines.upToNewRuns", { seconds: counted("machines.secondCount", limit.maximumSeconds) }) : st("machines.notKnownNow")}>
          {limit && <Select aria-label={st("machines.longestRun")} disabled={Boolean(busy)} value={limit.maxExecutionSeconds} onChange={(event) => void act("limit", async () => { await saveSidecarRuntimeExecutionProfile(spaceId, botId, item.installId, item.containerId, session, { max_execution_seconds: Number(event.target.value), expected_version: limit.version }); await reload(); }, st("machines.saved"))}>{seconds.map((value) => <option key={value} value={value}>{counted("machines.secondCount", value)}</option>)}</Select>}
        </Row>
      </Rows>
      {error && <Note tone="bad">{error}</Note>}
      <More title={moves ? st("machines.filesMovedCount", { count: moves.length }) : st("machines.filesMoved")}>{!moves ? <span className="n-grey">{st("machines.ownersSee")}</span> : moves.length === 0 ? <span className="n-grey">{st("machines.noFilesMoved")}</span> : <Rows>{moves.map((move) => <Move key={move.requestId} move={move} />)}</Rows>}</More>
    </div>
  );
}

function Move({ move }: { move: SidecarArtifactTransferReceipt }) {
  const state = transferState(move);
  const hash = (value: string | null | undefined) => value === null ? st("machines.noFile") : value?.slice(0, 12) ?? "";
  return <Row title={move.workspacePath ? st("machines.pathTo", { path: move.path, target: move.workspacePath }) : move.path} sub={[
    state === "review" ? move.direction === "export" ? st("machines.botFileChanged") : st("machines.programFileChanged") : state === "pending" ? st("machines.lookFirst") : "",
    move.direction === "export" ? st("machines.outOfProgram", { time: when(move.updatedAt) }) : st("machines.intoProgram", { time: when(move.updatedAt) }), move.result ? st("machines.bytesMark", { bytes: counted("machines.byteCount", move.result.bytes), digest: move.result.digest.slice(0, 12) }) : "", move.expectedHash !== undefined ? st("machines.expectedHash", { hash: hash(move.expectedHash) }) : "", move.currentHash !== undefined ? st("machines.foundHash", { hash: hash(move.currentHash) }) : "", move.errorCode ? words(move.errorCode) : "", st("machines.numberId", { id: move.requestId.slice(0, 12) }),
  ].filter(Boolean).join(". ")}><Pill tone={state === "done" ? "green" : state === "pending" ? undefined : "orange"}>{st(TRANSFER[state])}</Pill></Row>;
}
