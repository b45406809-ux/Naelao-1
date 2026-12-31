"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import type { ExtensionSettingsSchema } from "@naelao/agent-sdk";
import {
  applySpaceSharedExtensionUpdate, callSpaceExtensionSettingsAudit, callSpaceSharedExtensionApi, listSpaceSharedExtensionApps, listSpaceSharedExtensionReleases, listSpaceSharedExtensionUpdateReceipts, previewSpaceSharedExtensionUpdate, removeSpaceSharedExtension,
  setSpaceSharedExtensionEnabled, updateSpaceSharedExtensionFilesystemGrants, type ExtensionRelease, type SpaceSharedExtensionApp, type SpaceSharedExtensionUpdateReview,
} from "@/lib/api";
import { Bar, Button, Dialog, Failed, Loading, Note, PanelHead, Row, Rows, Select, Switch, useFeedback, useLoad } from "../../kit";
import { AppFrame } from "../machines/AppFrame";
import { Later } from "../machines/shared";
import { useAct, useRights, type Scope } from "../bots/parts";
import { Back, Letter } from "../reach/common";
import { AppActions } from "../work/AppActions";
import { ago, shortDate } from "../work/format";
import { addonState, blockWords, folderWord, nameOfAddon, readStorage, updateAsks } from "./addons";
import { FolderPicker, Question, questionLabel, type Answer } from "./Question";

const PublicPages = React.lazy(() => import("./PublicPages"));
type Here = Scope & { app: SpaceSharedExtensionApp; onChange: () => Promise<void> };

/** One add-on every bot in the Space can use: its own screen first, then what keeps it in order. */
export function Addon({ app, onBack, ...scope }: Here & { onBack: () => void }) {
  const { spaceId, session, onChange } = scope;
  const { confirm, say } = useFeedback();
  const { admin } = useRights();
  const { busy, error, act } = useAct();
  const state = addonState(app);
  const alone = React.useMemo(() => [app], [app]);
  const turn = (on: boolean) => act("turn", async () => {
    const result = await setSpaceSharedExtensionEnabled(spaceId, app.installation_id, session, on);
    await onChange();
    say(on ? t("t.isOn", { name: app.name }) : result.drained === false ? t("t.pausedDraining", { name: app.name, count: result.active_work_count ?? 0 }) : t("t.isPaused", { name: app.name }));
  });
  return (
    <div className="n-stack">
      <Back onBack={onBack}>Discover</Back>
      <PanelHead title={app.name} lead={state === "on" ? "On for every bot in this Space" : state === "paused" ? "Paused. Its data is kept." : "Stopped"}>
        {admin && <Switch label={t("t.isOn", { name: app.name })} on={state === "on"} disabled={Boolean(busy) || state === "blocked"} onChange={(on) => void turn(on)} />}
      </PanelHead>
      {state === "blocked" && <Note tone="warn">The maker&apos;s seal for this version is no longer trusted, so it can&apos;t run. Pick another version below, or remove it.</Note>}
      {error && <Note tone="bad">{error}</Note>}
      {state === "on" && <AppFrame key={app.app_id} spaceId={spaceId} botId={app.app_id} session={session} send={() => undefined} app={{ appId: app.app_id, oneBot: false, actionApps: app.business_action_apps, capabilities: app.capabilities }} />}
      {admin && app.release_version && <Versions {...scope} app={app} />}
      {app.requested_shared_filesystem.length > 0 && <Folders {...scope} app={app} mayChange={admin} />}
      <div>
        {state === "on" && Boolean(app.business_action_apps?.length) && <Later title="Do something in it yourself"><AppActions spaceId={spaceId} session={session} apps={alone} /></Later>}
        {state === "on" && app.settings_schema && app.capabilities.includes("extension.settings.read") && <Later title="Settings"><Settings {...scope} app={app} schema={app.settings_schema} mayChange={admin && app.capabilities.includes("extension.settings.configure")} /></Later>}
        {state === "on" && admin && app.runtime_primitive === "gadget" && <Later title="Pages on the web"><React.Suspense fallback={<Loading />}><PublicPages spaceId={spaceId} session={session} appId={app.app_id} name={app.name} /></React.Suspense></Later>}
        {app.runtime_primitive === "gadget" && state === "on" && <Later title="Space it uses"><Storage {...scope} app={app} /></Later>}
      </div>
      {admin && <Rows><Row title="Remove it" sub="Your data stays"><Button size="small" tone="red" onClick={() => confirm({
        title: `Remove ${app.name}?`, text: "Bots can't use it any more. The data it kept stays, and it is there again if you add it back.", yes: "Remove", red: true,
        run: async () => {
          // The server can answer with an error after it has already removed it, so the list decides.
          try { await removeSpaceSharedExtension(spaceId, app.installation_id, session); } catch (cause) {
            const left = await listSpaceSharedExtensionApps(spaceId, session).catch(() => null);
            if (!left || left.apps.some((item) => item.installation_id === app.installation_id)) throw new Error(`${app.name} may not be removed yet. Wait a moment and try again.`, { cause });
          }
          await onChange(); say(t("t.isRemoved", { name: app.name })); onBack(); },
      })}>Remove</Button></Row></Rows>}
    </div>
  );
}

function Folders({ app, spaceId, session, onChange, mayChange }: Here & { mayChange: boolean }) {
  const { busy, error, act } = useAct();
  const [chosen, setChosen] = React.useState(app.approved_shared_filesystem);
  const same = chosen.length === app.approved_shared_filesystem.length && chosen.every((grant) => app.approved_shared_filesystem.some((now) => now.path === grant.path && now.access === grant.access));
  if (!mayChange) return <p className="n-small n-grey">{app.approved_shared_filesystem.length ? `It may ${app.approved_shared_filesystem.map(folderWord).join(", ")}.` : "It has no access to shared folders."}</p>;
  return <>
    <FolderPicker asked={app.requested_shared_filesystem} chosen={chosen} disabled={Boolean(busy)} onChange={setChosen} />
    {!same && <span><Button tone="dark" busy={Boolean(busy)} onClick={() => void act("save", async () => { await updateSpaceSharedExtensionFilesystemGrants(spaceId, app.installation_id, session, chosen); await onChange(); }, "Saved")}>Save access</Button></span>}
    {error && <Note tone="bad">{error}</Note>}
  </>;
}

const time = (release: ExtensionRelease | undefined) => release ? Date.parse(release.createdAt) : 0;

function Versions({ app, spaceId, session, onChange }: Here) {
  const { busy, error, act } = useAct();
  const { say } = useFeedback();
  const [picked, setPicked] = React.useState("");
  const [review, setReview] = React.useState<{ review: SpaceSharedExtensionUpdateReview; back: boolean } | null>(null);
  const load = useLoad(() => listSpaceSharedExtensionReleases(spaceId, app.installation_id, session), [spaceId, app.installation_id, session, app.release_version]);
  const now = app.release_version!;
  const good = (load.data ?? []).filter((item) => item.signatureValid && item.publisher?.revoked !== true && item.version !== now).sort((a, b) => time(b) - time(a));
  const current = load.data?.find((item) => item.version === now);
  const next = good.find((item) => time(item) > time(current)), before = good.find((item) => time(item) < time(current));
  if (load.error) return <Failed onRetry={() => void load.reload()}>{load.error}</Failed>;
  if (!load.data) return <Loading rows={1} />;
  const look = (version: string) => act(version, async () => {
    const release = good.find((item) => item.version === version);
    setReview({ review: await previewSpaceSharedExtensionUpdate(spaceId, app.installation_id, session, now, version), back: time(release) < time(current) });
  });
  const apply = () => act("apply", async () => {
    const seen = review!.review, wasOn = app.status === "active", id = app.installation_id;
    try {
      if (wasOn) {
        const paused = await setSpaceSharedExtensionEnabled(spaceId, id, session, false);
        if (paused.drained === false) throw new Error("It is still finishing some work. Wait a moment, then try again.");
      }
      // Only a paused add-on can be changed, so it is checked again and must still ask for the same things.
      const fresh = await previewSpaceSharedExtensionUpdate(spaceId, id, session, now, seen.candidate.version);
      if (JSON.stringify(updateAsks(fresh)) !== JSON.stringify(updateAsks(seen)) || fresh.candidate.artifact_sha256 !== seen.candidate.artifact_sha256) { setReview({ ...review!, review: fresh }); throw new Error("What it asks for just changed. Read it again before you go on."); }
      if (!fresh.review.apply_supported || !fresh.update_review_token) throw new Error(blockWords(fresh.review.apply_block_reason));
      await applySpaceSharedExtensionUpdate(spaceId, id, session, fresh.update_review_token, fresh.review.authority_expanded, fresh.schema_migrations_retained.length > 0, fresh.dependency_expansion.length > 0);
      setReview(null);
      say(t("t.nowVersion", { name: app.name, version: seen.candidate.version }));
    } finally {
      if (wasOn) await setSpaceSharedExtensionEnabled(spaceId, id, session, true).catch(() => say(t("t.stillPaused", { name: app.name })));
      await onChange();
    }
  });
  const asks = review ? updateAsks(review.review) : [];
  return (
    <>
      <Rows>
        <Row title={next ? `Version ${next.version} is ready` : `Version ${now}`} sub={next ? `You have ${now}` : "The newest there is"}>
          {before && <Button size="small" tone="line" busy={busy === before.version} onClick={() => void look(before.version)}>Go back</Button>}
          {next && <Button size="small" tone="dark" busy={busy === next.version} onClick={() => void look(next.version)}>Update</Button>}
        </Row>
      </Rows>
      {error && !review && <Note tone="bad">{error}</Note>}
      <Later title="Other versions and past updates">
        {good.length > 0 && <span className="n-line"><Select aria-label="Version" style={{ width: "auto" }} value={picked} onChange={(event) => setPicked(event.target.value)}><option value="">Pick a version</option>{good.map((item) => <option key={item.version} value={item.version}>{item.version}, {shortDate(item.createdAt)}</option>)}</Select>
          <Button tone="line" disabled={!picked} busy={Boolean(picked) && busy === picked} onClick={() => void look(picked)}>See what changes</Button></span>}
        <Past spaceId={spaceId} session={session} id={app.installation_id} version={now} />
      </Later>
      {review && <Dialog title={review.back ? `Go back to version ${review.review.candidate.version}?` : `Update to version ${review.review.candidate.version}?`} onClose={() => setReview(null)}>
        <div className="n-stack">
          {asks.length ? <ul style={{ margin: 0, paddingInlineStart: 20 }}>{asks.map((ask) => <li key={ask}>{ask}</li>)}</ul> : <p>It asks for nothing new.</p>}
          {review.review.review.publisher_changed && <Note tone="warn">Another maker is behind this version.</Note>}
          <p className="n-small n-grey">{app.status === "active" ? "It pauses for a moment while this happens, then comes back on." : "It stays paused until you turn it on."}</p>
          {error && <Note tone="bad">{error}</Note>}
          <div className="n-dialog-end"><Button onClick={() => setReview(null)}>Not now</Button><Button tone="dark" busy={busy === "apply"} onClick={() => void apply()}>{review.back ? "Go back" : "Update"}</Button></div>
        </div>
      </Dialog>}
    </>
  );
}

function Past({ spaceId, session, id, version }: Scope & { id: string; version: string }) {
  const { data } = useLoad(() => listSpaceSharedExtensionUpdateReceipts(spaceId, session), [spaceId, session, version]);
  const mine = (data?.receipts ?? []).filter((item) => item.installation_id === id).slice(0, 5);
  return data && !mine.length ? <span className="n-small n-grey">No updates yet.</span> : <Rows>{mine.map((item) => <Row key={item.request_id} title={`${item.from_version} to ${item.to_version}`}
    sub={[ago(item.created_at), item.dependency_expansion.length > 0 && `also uses ${item.dependency_expansion.map((one) => nameOfAddon(one.extensionId, [])).join(", ")}`].filter(Boolean).join(", ")} />)}</Rows>;
}

function Storage({ app, spaceId, session }: Here) {
  const { data, error, reload } = useLoad(async () => readStorage(await callSpaceSharedExtensionApi(spaceId, app.app_id, session, { method: "GET", path: "/api/storage" }), app.app_id), [spaceId, app.app_id, session]);
  if (!data) return error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Loading rows={1} />;
  return <><span>{data.kept} used{data.rows === null ? "" : `, ${data.rows} rows in ${data.tables} ${data.tables === 1 ? "table" : "tables"}`}</span><Bar value={data.percent} label="Space used" />
    {data.fades && <Note tone="warn">Data in this add-on is erased after 14 days without use. Keep what matters somewhere else too.</Note>}</>;
}

interface Snapshot {
  settings: Record<string, Answer>; revision: number; can_configure?: boolean; migration_required?: boolean; activation_policy?: "owner_publish"; active_revision?: number; draft_revision?: number;
  draft?: { settings: Record<string, Answer> | null; revision: number; base_active_revision: number; status: string; migration_required?: boolean } | null;
}
const alike = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function Settings({ app, schema, spaceId, session, mayChange }: Here & { schema: ExtensionSettingsSchema; mayChange: boolean }) {
  const { confirm } = useFeedback();
  const { busy, error, act } = useAct();
  const [values, setValues] = React.useState<Record<string, Answer>>({});
  const call = async (body?: unknown) => await callSpaceSharedExtensionApi(spaceId, app.app_id, session, { path: "/api/settings", ...(body === undefined ? { method: "GET" } : { method: "PATCH", body }) }) as Snapshot;
  const load = useLoad(async () => {
    const now = await call();
    const draft = now.activation_policy === "owner_publish" && now.draft?.status === "draft" ? now.draft : null;
    setValues(draft?.settings ?? now.settings ?? {});
    return { now, draft };
  }, [spaceId, app.app_id, session]);
  if (!load.data) return load.error ? <Failed onRetry={() => void load.reload()}>{load.error}</Failed> : <Loading rows={2} />;
  const { now, draft } = load.data, drafts = now.activation_policy === "owner_publish", may = mayChange && now.can_configure !== false;
  const revision = now.active_revision ?? now.revision, draftRevision = now.draft_revision ?? now.draft?.revision ?? 0;
  const stale = Boolean(draft && draft.base_active_revision !== revision), changed = Boolean(now.migration_required || draft?.migration_required);
  const send = (body: unknown, done: string) => act("save", async () => { await call(body); await load.reload(); }, done);
  const shown = schema.fields.filter((field) => { const rule = "visibleWhen" in field ? field.visibleWhen : undefined; return !rule || values[rule.fieldId] === rule.equals; });
  const differs = draft ? schema.fields.filter((field) => !alike(now.settings[field.id] ?? field.defaultValue, values[field.id] ?? field.defaultValue)).map(questionLabel) : [];
  return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void send(drafts ? { action: "save_draft", settings: values, draft_revision: draftRevision, base_active_revision: revision } : { settings: values, revision }, drafts ? "Draft saved" : "Saved"); }}>
      {changed && <Note tone="warn">This add-on changed. Check the settings and save them once.</Note>}
      {stale && <Note tone="warn">The settings changed after this draft was made. Save the draft again before you use it.</Note>}
      {draft && <Note>Draft, not in use yet.{differs.length > 0 && ` Changed: ${differs.join(", ")}.`}</Note>}
      {shown.map((field) => <Question key={field.id} field={field} value={values[field.id]} disabled={!may || Boolean(busy)} onChange={(value) => setValues((old) => { const next = { ...old }; if (value === undefined) delete next[field.id]; else next[field.id] = value; return next; })} />)}
      {error && <Note tone="bad">{error}</Note>}
      {may ? <span className="n-line"><Button type="submit" tone="dark" busy={Boolean(busy)}>{drafts ? "Save draft" : "Save"}</Button>
        {draft && <Button disabled={Boolean(busy) || changed || stale || !alike(values, draft.settings ?? {})} onClick={() => confirm({ title: "Use these settings?", text: "The add-on starts using them right away, for every bot.", yes: "Use them", run: () => send({ action: "publish", draft_revision: draftRevision, expected_active_revision: revision, confirm: true }, "Settings are in use").then(() => undefined) })}>Use the draft</Button>}</span>
        : <span className="n-small n-grey">Only an admin can change these.</span>}
      <Later title="Who changed them"><History spaceId={spaceId} session={session} id={app.installation_id} schema={schema} revision={now.revision} /></Later>
    </form>
  );
}

function History({ spaceId, session, id, schema, revision }: Scope & { id: string; schema: ExtensionSettingsSchema; revision: number }) {
  const { data, error, reload } = useLoad(() => callSpaceExtensionSettingsAudit(spaceId, id, session), [spaceId, session, id, revision]);
  if (!data) return error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Loading rows={2} />;
  const label = (field: string) => { const known = schema.fields.find((item) => item.id === field); return known ? questionLabel(known) : field; };
  return data.events.length ? <Rows>{data.events.map((event) => <Row key={event.event_id} title={event.changed_field_ids.map(label).join(", ") || "Saved without changes"} sub={`${event.actor_agent_id ? "A helper" : event.actor_role === "owner" ? "An owner" : "An admin"}, ${ago(event.created_at)}`} />)}</Rows> : <span className="n-grey">No changes yet.</span>;
}
