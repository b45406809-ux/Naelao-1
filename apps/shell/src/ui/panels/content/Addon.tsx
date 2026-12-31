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
import { t as st } from "@/lib/i18n/screens/content";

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
      <Back onBack={onBack}>{st("content.addon.discover")}</Back>
      <PanelHead title={app.name} lead={state === "on" ? st("content.addon.onForAll") : state === "paused" ? st("content.addon.pausedKept") : st("content.addon.stopped")}>
        {admin && <Switch label={t("t.isOn", { name: app.name })} on={state === "on"} disabled={Boolean(busy) || state === "blocked"} onChange={(on) => void turn(on)} />}
      </PanelHead>
      {state === "blocked" && <Note tone="warn">{st("content.addon.sealGone")}</Note>}
      {error && <Note tone="bad">{error}</Note>}
      {state === "on" && <AppFrame key={app.app_id} spaceId={spaceId} botId={app.app_id} session={session} send={() => undefined} app={{ appId: app.app_id, oneBot: false, actionApps: app.business_action_apps, capabilities: app.capabilities }} />}
      {admin && app.release_version && <Versions {...scope} app={app} />}
      {app.requested_shared_filesystem.length > 0 && <Folders {...scope} app={app} mayChange={admin} />}
      <div>
        {state === "on" && Boolean(app.business_action_apps?.length) && <Later title={st("content.addon.doItself")}><AppActions spaceId={spaceId} session={session} apps={alone} /></Later>}
        {state === "on" && app.settings_schema && app.capabilities.includes("extension.settings.read") && <Later title={st("content.addon.settings")}><Settings {...scope} app={app} schema={app.settings_schema} mayChange={admin && app.capabilities.includes("extension.settings.configure")} /></Later>}
        {state === "on" && admin && app.runtime_primitive === "gadget" && <Later title={st("content.addon.webPages")}><React.Suspense fallback={<Loading />}><PublicPages spaceId={spaceId} session={session} appId={app.app_id} name={app.name} /></React.Suspense></Later>}
        {app.runtime_primitive === "gadget" && state === "on" && <Later title={st("content.addon.space")}><Storage {...scope} app={app} /></Later>}
      </div>
      {admin && <Rows><Row title={st("content.addon.removeIt")} sub={st("content.addon.dataStays")}><Button size="small" tone="red" onClick={() => confirm({
        title: st("content.removeNamed", { name: app.name }), text: st("content.addon.removeText"), yes: st("content.remove"), red: true,
        run: async () => {
          // The server can answer with an error after it has already removed it, so the list decides.
          try { await removeSpaceSharedExtension(spaceId, app.installation_id, session); } catch (cause) {
            const left = await listSpaceSharedExtensionApps(spaceId, session).catch(() => null);
            if (!left || left.apps.some((item) => item.installation_id === app.installation_id)) throw new Error(st("content.addon.notRemoved", { name: app.name }), { cause });
          }
          await onChange(); say(t("t.isRemoved", { name: app.name })); onBack(); },
      })}>{st("content.remove")}</Button></Row></Rows>}
    </div>
  );
}

function Folders({ app, spaceId, session, onChange, mayChange }: Here & { mayChange: boolean }) {
  const { busy, error, act } = useAct();
  const [chosen, setChosen] = React.useState(app.approved_shared_filesystem);
  const same = chosen.length === app.approved_shared_filesystem.length && chosen.every((grant) => app.approved_shared_filesystem.some((now) => now.path === grant.path && now.access === grant.access));
  if (!mayChange) return <p className="n-small n-grey">{app.approved_shared_filesystem.length ? st("content.addon.itMay", { list: app.approved_shared_filesystem.map(folderWord).join(", ") }) : st("content.addon.noFolders")}</p>;
  return <>
    <FolderPicker asked={app.requested_shared_filesystem} chosen={chosen} disabled={Boolean(busy)} onChange={setChosen} />
    {!same && <span><Button tone="dark" busy={Boolean(busy)} onClick={() => void act("save", async () => { await updateSpaceSharedExtensionFilesystemGrants(spaceId, app.installation_id, session, chosen); await onChange(); }, st("content.saved"))}>{st("content.addon.saveAccess")}</Button></span>}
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
        if (paused.drained === false) throw new Error(st("content.stillWorking"));
      }
      // Only a paused add-on can be changed, so it is checked again and must still ask for the same things.
      const fresh = await previewSpaceSharedExtensionUpdate(spaceId, id, session, now, seen.candidate.version);
      if (JSON.stringify(updateAsks(fresh)) !== JSON.stringify(updateAsks(seen)) || fresh.candidate.artifact_sha256 !== seen.candidate.artifact_sha256) { setReview({ ...review!, review: fresh }); throw new Error(st("content.versions.changedAsks")); }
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
        <Row title={next ? st("content.versions.ready", { version: next.version }) : st("content.versionNumber", { version: now })} sub={next ? st("content.versions.youHave", { version: now }) : st("content.versions.newest")}>
          {before && <Button size="small" tone="line" busy={busy === before.version} onClick={() => void look(before.version)}>{st("content.versions.goBack")}</Button>}
          {next && <Button size="small" tone="dark" busy={busy === next.version} onClick={() => void look(next.version)}>{st("content.update")}</Button>}
        </Row>
      </Rows>
      {error && !review && <Note tone="bad">{error}</Note>}
      <Later title={st("content.versions.others")}>
        {good.length > 0 && <span className="n-line"><Select aria-label={st("content.version")} style={{ width: "auto" }} value={picked} onChange={(event) => setPicked(event.target.value)}><option value="">{st("content.versions.pick")}</option>{good.map((item) => <option key={item.version} value={item.version}>{item.version}, {shortDate(item.createdAt)}</option>)}</Select>
          <Button tone="line" disabled={!picked} busy={Boolean(picked) && busy === picked} onClick={() => void look(picked)}>{st("content.versions.see")}</Button></span>}
        <Past spaceId={spaceId} session={session} id={app.installation_id} version={now} />
      </Later>
      {review && <Dialog title={st(review.back ? "content.versions.backTitle" : "content.versions.toTitle", { version: review.review.candidate.version })} onClose={() => setReview(null)}>
        <div className="n-stack">
          {asks.length ? <ul style={{ margin: 0, paddingInlineStart: 20 }}>{asks.map((ask) => <li key={ask}>{ask}</li>)}</ul> : <p>{st("content.versions.nothingNew")}</p>}
          {review.review.review.publisher_changed && <Note tone="warn">{st("content.versions.otherMaker")}</Note>}
          <p className="n-small n-grey">{app.status === "active" ? st("content.versions.pausesThenOn") : st("content.versions.staysPaused")}</p>
          {error && <Note tone="bad">{error}</Note>}
          <div className="n-dialog-end"><Button onClick={() => setReview(null)}>{st("content.notNow")}</Button><Button tone="dark" busy={busy === "apply"} onClick={() => void apply()}>{review.back ? st("content.versions.goBack") : st("content.update")}</Button></div>
        </div>
      </Dialog>}
    </>
  );
}

function Past({ spaceId, session, id, version }: Scope & { id: string; version: string }) {
  const { data } = useLoad(() => listSpaceSharedExtensionUpdateReceipts(spaceId, session), [spaceId, session, version]);
  const mine = (data?.receipts ?? []).filter((item) => item.installation_id === id).slice(0, 5);
  return data && !mine.length ? <span className="n-small n-grey">{st("content.past.none")}</span> : <Rows>{mine.map((item) => <Row key={item.request_id} title={st("content.past.fromTo", { from: item.from_version, to: item.to_version })}
    sub={[ago(item.created_at), item.dependency_expansion.length > 0 && st("content.past.alsoUses", { list: item.dependency_expansion.map((one) => nameOfAddon(one.extensionId, [])).join(", ") })].filter(Boolean).join(", ")} />)}</Rows>;
}

function Storage({ app, spaceId, session }: Here) {
  const { data, error, reload } = useLoad(async () => readStorage(await callSpaceSharedExtensionApi(spaceId, app.app_id, session, { method: "GET", path: "/api/storage" }), app.app_id), [spaceId, app.app_id, session]);
  if (!data) return error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Loading rows={1} />;
  return <><span>{data.rows === null ? st("content.storage.used", { kept: data.kept }) : st("content.storage.usedRows", { kept: data.kept, rows: data.rows, count: data.tables ?? 0 })}</span><Bar value={data.percent} label={st("content.storage.bar")} />
    {data.fades && <Note tone="warn">{st("content.storage.fades")}</Note>}</>;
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
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void send(drafts ? { action: "save_draft", settings: values, draft_revision: draftRevision, base_active_revision: revision } : { settings: values, revision }, st(drafts ? "content.settings.draftSaved" : "content.saved")); }}>
      {changed && <Note tone="warn">{st("content.settings.addonChanged")}</Note>}
      {stale && <Note tone="warn">{st("content.settings.stale")}</Note>}
      {draft && <Note>{st("content.settings.draft")}{differs.length > 0 && ` ${st("content.settings.changedList", { list: differs.join(", ") })}`}</Note>}
      {shown.map((field) => <Question key={field.id} field={field} value={values[field.id]} disabled={!may || Boolean(busy)} onChange={(value) => setValues((old) => { const next = { ...old }; if (value === undefined) delete next[field.id]; else next[field.id] = value; return next; })} />)}
      {error && <Note tone="bad">{error}</Note>}
      {may ? <span className="n-line"><Button type="submit" tone="dark" busy={Boolean(busy)}>{drafts ? st("content.settings.saveDraft") : st("content.save")}</Button>
        {draft && <Button disabled={Boolean(busy) || changed || stale || !alike(values, draft.settings ?? {})} onClick={() => confirm({ title: st("content.settings.useTitle"), text: st("content.settings.useText"), yes: st("content.settings.useThem"), run: () => send({ action: "publish", draft_revision: draftRevision, expected_active_revision: revision, confirm: true }, st("content.settings.inUse")).then(() => undefined) })}>{st("content.settings.useDraft")}</Button>}</span>
        : <span className="n-small n-grey">{st("content.settings.adminOnly")}</span>}
      <Later title={st("content.settings.who")}><History spaceId={spaceId} session={session} id={app.installation_id} schema={schema} revision={now.revision} /></Later>
    </form>
  );
}

function History({ spaceId, session, id, schema, revision }: Scope & { id: string; schema: ExtensionSettingsSchema; revision: number }) {
  const { data, error, reload } = useLoad(() => callSpaceExtensionSettingsAudit(spaceId, id, session), [spaceId, session, id, revision]);
  if (!data) return error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Loading rows={2} />;
  const label = (field: string) => { const known = schema.fields.find((item) => item.id === field); return known ? questionLabel(known) : field; };
  return data.events.length ? <Rows>{data.events.map((event) => <Row key={event.event_id} title={event.changed_field_ids.map(label).join(", ") || st("content.settings.noChanges")} sub={`${st(event.actor_agent_id ? "content.settings.byHelper" : event.actor_role === "owner" ? "content.settings.byOwner" : "content.settings.byAdmin")}, ${ago(event.created_at)}`} />)}</Rows> : <span className="n-grey">{st("content.settings.none")}</span>;
}
