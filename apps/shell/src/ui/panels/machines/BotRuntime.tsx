"use client";

import { t, dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import {
  ApiError, cancelProjectComputeAdmission, captureProjectMainPrivateState, getManagedRuntimeProfile, getModalSandboxOperationStatus, getProjectMainPrivateState, getProjectMainRestartRecipes, getProjectMainRuntimeProfile,
  getSidecarArtifactTransfers, getSidecarRuntimeExecutionProfile, getWorkspaceRetentionPolicy, listContainerInstallations, listProjectComputeAdmissions, listProjectRuntimeBudgetReservations, resetManagedRuntimeProfile,
  restoreProjectMainPrivateState, saveProjectMainPrivateState, saveProjectMainRestartRecipes, saveProjectMainRuntimeProfile, saveSidecarRuntimeExecutionProfile, saveWorkspaceRetentionPolicy,
  type ProjectMainRestartRecipe, type SessionCredentials, type SidecarArtifactTransferReceipt,
} from "@/lib/api";
import { Button, Failed, Field, Input, Loading, More, Note, Pill, Row, Rows, Select, Switch, TextArea, plainError, useFeedback, useLoad } from "../../kit";
import { useAct } from "../bots/parts";
import { containersOf, isProfile, localTime, pathsIn, plural, retentionProblem, runtimeLabel, sizeName, transferState, when, words, type BotContainer } from "./machines";
import { Later } from "./shared";

interface Scope { spaceId: string; botId: string; session: SessionCredentials }

/** Everything technical about the computer one bot works on. */
export function BotRuntime(scope: Scope) {
  return (
    <div className="n-stack" style={{ gap: 0 }}>
      <Later title="Size and state"><Main {...scope} /></Later>
      <Later title="Waiting for a free place"><Queue {...scope} /></Later>
      <Later title="Credits set aside"><Holds {...scope} /></Later>
      <Later title="Private files backup"><PrivateFiles {...scope} /></Later>
      <Later title="Restart notes"><Restart {...scope} /></Later>
      <Later title="How long files are kept"><Retention {...scope} /></Later>
      <Later title="Add-on programs"><Containers {...scope} /></Later>
      <Later title="Graphics computer history"><Graphics {...scope} /></Later>
    </div>
  );
}

/** Loads one section; a missing right is said plainly instead of as a failure. */
function useSection<T>(load: () => Promise<T>, deps: React.DependencyList): { data: T | null; reload: () => Promise<void>; shown: React.ReactNode } {
  const state = useLoad(async () => {
    try { return { value: await load(), denied: false as const }; } catch (cause) { if (cause instanceof ApiError && cause.status === 403) return { value: null, denied: true as const }; throw cause; }
  }, deps);
  const shown = state.data ? state.data.denied ? <span className="n-grey">Owners and admins can see this.</span> : null : state.error ? <Failed onRetry={() => void state.reload()}>{state.error}</Failed> : <Loading rows={2} />;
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
        <Row title="Size" sub={`${data.runtimeEnabled ? "A change counts from the next start" : "Computers are off here for now. Your choice is kept"}${over ? ". This size is more than your plan allows" : ""}`}>
          <Select aria-label="Size of this bot's computer" value={data.profile} disabled={Boolean(busy)} onChange={(event) => { const profile = event.target.value; if (isProfile(profile)) void act("size", async () => { await saveProjectMainRuntimeProfile(spaceId, botId, session, { profile, expected_version: data.version }); await reload(); }, "Saved"); }}>
            {over && <option value={data.profile}>{sizeName(data.profile)}</option>}{data.allowedProfiles.map((item) => <option key={item} value={item}>{sizeName(item)}</option>)}
          </Select></Row>
        <Row title="State" sub={[status?.lastSeenAt ? `Last seen ${when(status.lastSeenAt)}` : "", status ? `Start number ${status.allocationGeneration}` : "", status && !status.liveHealthVerified ? "As last recorded, not checked right now" : ""].filter(Boolean).join(". ")}><Pill tone={status?.state === "active" ? "green" : undefined}>{runtimeLabel(status?.state)}</Pill></Row>
        {hold && <Row title="Credits set aside" sub={hold.expiresAt ? `Until ${when(hold.expiresAt)}` : undefined}><span>{words(hold.status)}</span></Row>}
        {copy && <Row title="Saved copy of the computer" sub={copy.state === "ttl_elapsed_unverified" ? `Its time ran out ${when(copy.expiresAt)}. Naelao cannot confirm that it is deleted` : `${copy.state === "erasure_notified" ? "Deletion was asked for. " : copy.state === "reference_dropped" ? "No longer used. " : ""}Kept until ${when(copy.expiresAt)}`} />}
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
      {data.admissions.length + data.expired.length + rejected.length === 0 ? <span className="n-grey">Nothing is waiting.</span> : <Rows>
        {data.admissions.map((item) => { const waits = item.status === "waiting_for_capacity"; return (
          <Row key={item.execution_id} title={waits ? `Waiting${item.queue_position !== undefined ? `, number ${item.queue_position} in line` : ""}` : "Has a place"} sub={`Asked ${when(item.requested_at)}. Job ${short(item.execution_id)}, for ${short(item.actor_id)}`}>
            {waits && <Button size="small" tone="line" onClick={() => confirm({ title: "Cancel this job?", text: "It has not started yet.", yes: "Cancel it", no: "Let it wait", red: true, run: async () => { const result = await cancelProjectComputeAdmission(spaceId, botId, item.execution_id, session); await reload(); say(result.already_finished ? t("t.alreadyFinished") : t("t.cancelled")); } })}>Cancel</Button>}
          </Row>); })}
        {data.expired.map((item) => <Row key={`old:${item.execution_id}`} title="Waited too long" sub={`Gave up ${when(item.expired_at)}. Job ${short(item.execution_id)}, for ${short(item.actor_id)}`} />)}
        {rejected.map((item) => <Row key={`full:${item.execution_id}`} title="The line was full" sub={`${when(item.requested_at)}. Ask the bot to try again. Job ${short(item.execution_id)}, for ${short(item.actor_id)}`} />)}
      </Rows>}
      <span><Button size="small" icon="refresh" onClick={() => void reload()}>Look again</Button></span>
    </>
  );
}

function Holds({ spaceId, botId, session }: Scope) {
  const { data, reload, shown } = useSection(async () => (await listProjectRuntimeBudgetReservations(spaceId, botId, session)).reservations, [spaceId, botId, session]);
  if (!data) return shown;
  return (
    <>
      {data.length === 0 ? <span className="n-grey">No credits are set aside for this bot's computer.</span> : <Rows>{data.map((item) => (
        <Row key={item.reservationId} title={`${item.runtimeKind === "project_main" ? "Its computer" : `Add-on ${item.installationId?.slice(0, 12) ?? ""}`}, ${plural(item.reservedCredits, "credit")}`} sub={`${item.chargedCredits === null ? "Nothing charged yet" : `${plural(item.chargedCredits, "credit")} charged`}. From ${when(item.createdAt)} until ${when(item.expiresAt)}`}><span>{words(item.status)}</span></Row>))}</Rows>}
      <span><Button size="small" icon="refresh" onClick={() => void reload()}>Look again</Button></span>
      <span className="n-small n-grey">Programs that people installed only for themselves are not in this list.</span>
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
      <Field label="Files to back up" hint={`One per line, inside ${data.privatePath}. Up to 20. Leave out passwords and sign-ins.`}><TextArea rows={3} maxLength={8192} placeholder="settings/preferences.json" value={text ?? data.paths.join("\n")} disabled={Boolean(busy) || request !== null} onChange={(event) => setText(event.target.value)} /></Field>
      {request && !busy && <Note tone="warn">The last backup gave no answer. Try it again before you change the list.</Note>}
      {error && <Note tone="bad">{error}</Note>}
      <span className="n-line">
        <Button tone={changed ? "dark" : "line"} busy={busy === "save"} disabled={!changed || request !== null} onClick={() => void act("save", async () => { await saveProjectMainPrivateState(spaceId, botId, session, { paths, expected_version: data.version }); setText(null); await reload(); }, "Saved")}>Save list</Button>
        {data.paths.length > 0 && <Button tone="line" disabled={!ready || changed} onClick={() => confirm({ title: "Back up these files?", text: `${plural(data.paths.length, "file")}, locked with a key${backup.enabled ? ` and kept for ${plural(backup.retentionDays, "day")}` : ""}. Together at most 512 KB.`, yes: "Back up", run: async () => {
          const id = request ?? crypto.randomUUID(); setRequest(id);
          await captureProjectMainPrivateState(spaceId, botId, session, { request_id: id, expected_version: data.version });
          setRequest(null); await reload(); say(t("t.backedUp"));
        } })}>Back up now</Button>}
      </span>
      <span className="n-small n-grey">{backup.enabled ? `Kept for ${plural(backup.retentionDays, "day")}, up to ${Math.round(backup.quotaBytes / 1_048_576)} MB for this bot.${data.runtimeEnabled ? "" : " Computers are off here for now, so backups wait."}` : "Backups are off on this Naelao for now. Your list is kept."}</span>
      {data.backups.length > 0 && <Rows label="Backups">{data.backups.map((item) => (
        <Row key={item.backupId} title={when(item.createdAt)} sub={`${plural(item.fileCount, "file")}, ${Math.ceil(item.ciphertextBytes / 1024)} KB. Kept until ${when(item.expiresAt)}${item.state !== "available" ? `. ${words(item.state)}` : ""}`}>
          <Button size="small" tone="line" disabled={item.state !== "available" || !ready} onClick={() => confirm({ title: "Put missing files back?", text: "Only files that are gone come back. Files that are there stay as they are.", yes: "Put back", run: async () => { const result = await restoreProjectMainPrivateState(spaceId, botId, item.backupId, session); await reload(); say(t("t.filesBack", { count: result.restoredPaths.length, kept: result.preservedPaths.length })); } })}>Put back</Button>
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
    try { await saveProjectMainRestartRecipes(spaceId, botId, session, { recipes, expected_version: data.version }); } catch (cause) { throw cause instanceof ApiError && cause.status === 409 ? new Error("Somebody else changed these notes. Load them again, then make your change.") : cause; }
    setDraft(null); await reload();
  }, "Saved");
  return (
    <>
      <span className="n-grey">How to start this bot's services again. These are notes for people: Naelao does not run them. Do not write passwords here.</span>
      {recipes.map((item, index) => (
        <More key={index} title={item.label || `Service ${index + 1}`} open={draft !== null && index >= data.recipes.length}>
          <Field label="Name"><Input value={item.label} maxLength={80} onChange={(event) => change(index, { label: event.target.value })} /></Field>
          <Field label="Short id"><Input value={item.id} maxLength={64} onChange={(event) => change(index, { id: event.target.value })} /></Field>
          <Field label="Folder" hint="Inside the bot's files"><Input value={item.workingDirectory} maxLength={160} onChange={(event) => change(index, { workingDirectory: event.target.value })} /></Field>
          <Field label="Command" hint="One word per line"><TextArea rows={4} maxLength={2048} value={item.argv.join("\n")} onChange={(event) => change(index, { argv: event.target.value.split("\n") })} /></Field>
          <Field label="How to check that it works"><TextArea rows={2} maxLength={240} value={item.manualVerification} onChange={(event) => change(index, { manualVerification: event.target.value })} /></Field>
          <span><Button size="small" tone="line" onClick={() => setDraft(recipes.filter((_, place) => place !== index))}>Take out</Button></span>
        </More>))}
      {error && <Note tone="bad"><span className="n-line">{error}<Button size="small" tone="line" onClick={() => { setDraft(null); setError(""); void reload(); }}>Load again</Button></span></Note>}
      <span className="n-line"><Button tone="line" icon="plus" disabled={recipes.length >= 10} onClick={add}>Add a service</Button>{draft && <><Button tone="dark" busy={busy === "save"} onClick={() => void save()}>Save</Button><Button onClick={() => setDraft(null)}>Undo changes</Button></>}</span>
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
    if (held && !now.hold) return confirm({ title: "Stop keeping everything?", text: "Old files can be cleaned up again, and the bot can be deleted.", yes: "Stop keeping", red: true, run: save });
    setBusy(true);
    try { await save(); } catch (cause) { setError(plainError(cause)); } finally { setBusy(false); }
  };
  return (
    <form className="n-stack" onSubmit={(event) => void submit(event)}>
      <Field label="Days to keep files that are not in use yet" hint="From 7 to 3650"><Input type="number" min={7} max={3650} step={1} value={now.days} onChange={(event) => set({ days: event.target.value })} /></Field>
      <Row title="Keep everything for legal reasons" sub="Nothing is cleaned up and the bot cannot be deleted while this is on"><Switch label="Keep everything for legal reasons" on={now.hold} onChange={(hold) => set({ hold })} /></Row>
      {now.hold && <Field label="Until" hint="Leave empty for no end"><Input type="datetime-local" value={now.until} onChange={(event) => set({ until: event.target.value })} /></Field>}
      {data.legalHold && <span className="n-small n-grey">{held ? "On" : "Ended"}{data.legalHold.expiresAt ? `, until ${when(data.legalHold.expiresAt)}` : ""}. Reason: {data.legalHold.reason}</span>}
      {form && <Field label="Why do you change this?" hint="It is kept in the record. At least 10 letters"><TextArea rows={2} maxLength={500} value={now.reason} onChange={(event) => set({ reason: event.target.value })} /></Field>}
      {error && <Note tone="bad">{error}</Note>}
      {form && <span className="n-line"><Button type="submit" tone="dark" busy={busy} disabled={!now.reason.trim()}>Save</Button><Button onClick={() => { setForm(null); setError(""); }}>Undo changes</Button></span>}
      <span className="n-small n-grey">This does not cover saved copies of a computer or backups at other companies.</span>
    </form>
  );
}

function Graphics({ spaceId, botId, session }: Scope) {
  const { data, shown } = useSection(async () => (await getModalSandboxOperationStatus(spaceId, botId, session)).operations, [spaceId, botId, session]);
  if (!data) return shown;
  return data.length === 0 ? <span className="n-grey">This bot has not used a graphics computer.</span> : <Rows>{data.map((item) => (
    <Row key={item.operationId} title={`${when(item.createdAt)}, ${item.region}`} sub={`${plural(item.reservedCredits, "credit")} set aside, ${item.actualCredits === null ? "use not reported" : `${plural(item.actualCredits, "credit")} used`}${item.overrunCredits !== null ? `, ${item.overrunCredits.toLocaleString(dateLocale())} over` : ""}${item.errorCode ? `. ${words(item.errorCode)}` : ""}. Changed ${when(item.updatedAt)}`}><span>{words(item.state)}</span></Row>))}</Rows>;
}

function Containers(scope: Scope) {
  const { spaceId, botId, session } = scope;
  const [typed, setTyped] = React.useState("");
  const [branch, setBranch] = React.useState("");
  const { data, shown } = useSection(async () => containersOf((await listContainerInstallations(spaceId, session, botId)).installations, botId), [spaceId, botId, session]);
  if (!data) return shown;
  if (data.length === 0) return <span className="n-grey">No add-on runs its own program for this bot.</span>;
  return (
    <>
      <form className="n-line" onSubmit={(event) => { event.preventDefault(); setBranch(typed.trim()); }}><span style={{ flex: "1 1 200px" }}><Input aria-label="Working copy" placeholder="Working copy (empty: the main one)" maxLength={160} value={typed} onChange={(event) => setTyped(event.target.value)} /></span><Button type="submit" tone="line">Show</Button></form>
      {data.map((item) => <Container key={`${item.installId}:${item.containerId}:${branch}`} {...scope} item={item} branch={branch || undefined} />)}
    </>
  );
}

const TRANSFER = { review: "Needs a look", pending: "No answer yet", done: "Done", failed: "Failed" } as const;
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
        <Row title="Saved state" sub={state ? `${state.checkpoint_created_at ? `Saved ${when(state.checkpoint_created_at)}` : "Nothing saved"}${state.enabled ? "" : ". Saving is off here"}` : "Not known right now"}>
          {state && <><span>{state.state === "active" ? "On" : state.state === "checkpointed" ? "Saved" : "Empty"}</span>
            <Button size="small" tone="line" onClick={() => confirm({ title: `Start ${item.name} fresh?`, text: "It stops, and what it saved inside itself is gone. The bot's own files stay.", yes: "Start fresh", red: true, run: async () => { await resetManagedRuntimeProfile(spaceId, botId, item.installId, item.containerId, session, branch); await reload(); say(t("t.startedFresh")); } })}>Start fresh</Button></>}
        </Row>
        <Row title="Longest run" sub={limit ? `Up to ${plural(limit.maximumSeconds, "second")}. Counts for new runs` : "Not known right now"}>
          {limit && <Select aria-label="Longest run" disabled={Boolean(busy)} value={limit.maxExecutionSeconds} onChange={(event) => void act("limit", async () => { await saveSidecarRuntimeExecutionProfile(spaceId, botId, item.installId, item.containerId, session, { max_execution_seconds: Number(event.target.value), expected_version: limit.version }); await reload(); }, "Saved")}>{seconds.map((value) => <option key={value} value={value}>{plural(value, "second")}</option>)}</Select>}
        </Row>
      </Rows>
      {error && <Note tone="bad">{error}</Note>}
      <More title={moves ? `Files moved (${moves.length})` : "Files moved"}>{!moves ? <span className="n-grey">Owners and admins can see this.</span> : moves.length === 0 ? <span className="n-grey">No files moved lately.</span> : <Rows>{moves.map((move) => <Move key={move.requestId} move={move} />)}</Rows>}</More>
    </div>
  );
}

function Move({ move }: { move: SidecarArtifactTransferReceipt }) {
  const state = transferState(move);
  const hash = (value: string | null | undefined) => value === null ? "no file" : value?.slice(0, 12);
  return <Row title={`${move.path}${move.workspacePath ? ` to ${move.workspacePath}` : ""}`} sub={[
    state === "review" ? move.direction === "export" ? "The bot's file changed in the meantime, so it was not replaced. Look at both, then try again" : "The program's file changed in the meantime, so it was kept. Look at both, then try again" : state === "pending" ? "Look at the file before you try again" : "",
    `${move.direction === "export" ? "Out of" : "Into"} the program, ${when(move.updatedAt)}`, move.result ? `${plural(move.result.bytes, "byte")}, mark ${move.result.digest.slice(0, 12)}` : "", move.expectedHash !== undefined ? `Expected ${hash(move.expectedHash)}` : "", move.currentHash !== undefined ? `found ${hash(move.currentHash)}` : "", move.errorCode ? words(move.errorCode) : "", `Number ${move.requestId.slice(0, 12)}`,
  ].filter(Boolean).join(". ")}><Pill tone={state === "done" ? "green" : state === "pending" ? undefined : "orange"}>{TRANSFER[state]}</Pill></Row>;
}
