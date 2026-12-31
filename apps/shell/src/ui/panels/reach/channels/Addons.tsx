"use client";

import { t as st } from "@/lib/i18n/screens/bots";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { clearChannelExtensionSessionState, connectExtensionTelegram, connectExtensionWhatsApp, disconnectExtensionProvider, getChannelExtensionSessionSummary, getExtensionProviderConnection, installProjectChannelExtension, listChannelExtensionInstallations, listExtensionProviderRevocations, listExtensionSlackRoutes, listProjectExtensionReleases, removeChannelExtension, retryExtensionProviderRevocation, reviewProjectExtensionUpdate, rollbackProjectExtension, saveExtensionSlackRoutes, setProjectExtensionEnabled, startExtensionSlackOAuth, type ChannelExtensionInstallation, type ProjectExtensionUpdateReview } from "@/lib/api";
import { projectExtensionRollbackReview } from "@/lib/extension-rollback-review";
import { Button, Dialog, Failed, Field, Input, Loading, Menu, More, Note, Row, Rows, Segment, Select, Switch, TextArea, useFeedback, useLoad } from "../../../kit";
import { CopyText, moment, Problem, useAct, words, type Where } from "../common";
import { channelName, fileAccess, isPhoneNumberId } from "./catalogue";

type BotWhere = Where & { projectId: string };
/** Small programs that answer clients on a channel. Made by a developer, chosen by the owner. */
export function Addons({ spaceId, session, projectId, onChange }: BotWhere & { onChange: () => Promise<void> }) {
  const { confirm, say } = useFeedback();
  const { data, error, reload } = useLoad(async () => { const [items, cleanups] = await Promise.all([listChannelExtensionInstallations(spaceId, projectId, session), listExtensionProviderRevocations(spaceId, projectId, session).catch(() => [])]); return { items, cleanups }; }, [spaceId, projectId, session]);
  const [adding, setAdding] = React.useState(false);
  const [open, setOpen] = React.useState<string | null>(null);
  const { busy, error: problem, act } = useAct();
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading rows={2} />;
  const refresh = async () => { await Promise.all([reload(), onChange()]); };
  const left = data.cleanups.filter((item) => item.status !== "complete");
  return (
    <>
      <p className="n-grey">{st("bots.ad.lead")}</p>
      {data.items.length > 0 && <Rows>{data.items.map((item) => (
        <React.Fragment key={item.instance_id}>
          <Row title={item.name} sub={[item.status === "active" ? st("bots.on") : st("bots.paused"), item.scope === "PROJECT_SHARED" && st("bots.ad.forPeople"), item.version && st("bots.ad.version", { version: item.version })].filter(Boolean).join(", ")} onOpen={() => setOpen(open === item.instance_id ? null : item.instance_id)}>
            <Switch on={item.status === "active"} disabled={busy !== null} label={st("bots.ad.isOn", { name: item.name })} onChange={(on) => void act("switch", async () => { await setProjectExtensionEnabled(spaceId, projectId, item.instance_id, session, on); await refresh(); }, on ? st("bots.ad.isOn", { name: item.name }) : st("bots.isPaused", { name: item.name }))} />
            <Menu label={st("bots.moreFor", { name: item.name })} items={[{ label: st("bots.remove"), icon: "trash", bad: true, onSelect: () => confirm({ title: st("bots.removeQ", { name: item.name }), text: st("bots.ad.removeText"), yes: st("bots.remove"), red: true, run: async () => { await removeChannelExtension(spaceId, projectId, item.instance_id, session); await refresh(); say(t("t.isRemoved", { name: item.name })); } }) }]} />
          </Row>
          {open === item.instance_id && item.status === "active" && <Addon where={{ spaceId, session, projectId }} item={item} onChange={refresh} />}
        </React.Fragment>
      ))}</Rows>}
      {left.length > 0 && <Rows label={st("bots.ad.cleanup")}>{left.map((item) => <Row key={item.operation_id} title={channelName(item.provider)} sub={item.status === "pending" ? st("bots.ad.cleanPending") : st("bots.ad.cleanManual")}>{item.status === "pending" && <Button size="small" tone="line" busy={busy === item.operation_id} onClick={() => void act(item.operation_id, async () => { await retryExtensionProviderRevocation(spaceId, projectId, item.operation_id, session); await reload(); }, st("bots.tried"))}>{st("bots.tryAgain")}</Button>}</Row>)}</Rows>}
      <Problem>{problem}</Problem>
      <Button tone="line" icon="plus" style={{ alignSelf: "flex-start" }} onClick={() => setAdding(true)}>{st("bots.ad.add")}</Button>
      {adding && <Install where={{ spaceId, session, projectId }} items={data.items} onClose={() => setAdding(false)} onDone={async () => { setAdding(false); await refresh(); say(t("t.addonInstalled")); }} />}
    </>
  );
}

function Addon({ where, item, onChange }: { where: BotWhere; item: ChannelExtensionInstallation; onChange: () => Promise<void> }) {
  const { spaceId, session, projectId } = where;
  const { confirm, say } = useFeedback();
  const keeps = item.channels.some((channel) => channel.session?.enabled);
  const { data: kept, reload } = useLoad(async () => keeps ? getChannelExtensionSessionSummary(spaceId, projectId, item.instance_id, session) : null, [keeps, item.instance_id]);
  return (
    <div className="n-stack" style={{ padding: "4px 0 14px" }}>
      {item.channels.some((channel) => channel.attachment_access?.mode === "read_text") && <p className="n-small n-grey">{st("bots.ad.readText")}</p>}
      {item.channels.some((channel) => channel.attachment_access?.mode === "read_image") && <p className="n-small n-grey">{st("bots.ad.readImage")}</p>}
      {(item.connections ?? []).map((connection) => <Account key={connection.id} where={where} item={item} connection={connection} onChange={onChange} />)}
      {kept && <Row title={st("bots.ad.remembers")} sub={kept.activeConversations ? kept.nextExpiryAt ? st("bots.ad.forgets", { conversations: st("bots.ad.convs", { count: kept.activeConversations, n: kept.activeConversations }), when: moment(kept.nextExpiryAt) }) : st("bots.ad.convs", { count: kept.activeConversations, n: kept.activeConversations }) : st("bots.nothingYet")}>{kept.activeConversations > 0 && <Button size="small" onClick={() => confirm({ title: st("bots.ad.forgetQ"), text: st("bots.ad.forgetText"), yes: st("bots.forget"), red: true, run: async () => { await clearChannelExtensionSessionState(spaceId, projectId, item.instance_id, session); await reload(); say(t("t.forgotten")); } })}>{st("bots.forget")}</Button>}</Row>}
      <Versions where={where} item={item} onChange={onChange} />
    </div>
  );
}

const GONE: Record<string, string> = {
  get slack_token_revoked() { return st("bots.g.slack"); }, get telegram_webhook_deleted() { return st("bots.g.tg"); }, get shared_telegram_webhook_retained() { return st("bots.g.tgShared"); },
  get whatsapp_subscription_removed() { return st("bots.g.wa"); }, get shared_whatsapp_subscription_retained() { return st("bots.g.waShared"); },
};
function Account({ where, item, connection, onChange }: { where: BotWhere; item: ChannelExtensionInstallation; connection: { id: string; provider: string; purpose: string }; onChange: () => Promise<void> }) {
  const { spaceId, session, projectId } = where;
  const { confirm, say } = useFeedback();
  const { data, error, loading, reload } = useLoad(() => getExtensionProviderConnection(spaceId, projectId, item.instance_id, connection.id, session), [spaceId, projectId, item.instance_id, connection.id]);
  const { busy, error: problem, setError, act } = useAct();
  const [token, setToken] = React.useState("");
  const [phoneId, setPhoneId] = React.useState("");
  const [hook, setHook] = React.useState("");
  const [rooms, setRooms] = React.useState<Array<{ id: string; name: string; private: boolean }> | null>(null);
  const [picked, setPicked] = React.useState<string[]>([]);
  React.useEffect(() => { setPicked(data?.routing_keys ?? []); }, [data]);
  React.useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    if (connection.provider !== "slack") return;
    if (query.has("extension_connection_error")) setError(st("bots.slackFail"));
  }, [connection.provider, setError]);
  const name = channelName(connection.provider), live = data?.status === "active";
  const connect = () => act("connect", async () => {
    if (connection.provider === "slack") { window.location.assign((await startExtensionSlackOAuth(spaceId, projectId, item.instance_id, connection.id, window.location.href, session)).authorize_url); return; }
    if (connection.provider === "telegram") await connectExtensionTelegram(spaceId, projectId, item.instance_id, connection.id, token.trim(), session);
    if (connection.provider === "whatsapp") setHook((await connectExtensionWhatsApp(spaceId, projectId, item.instance_id, connection.id, token.trim(), phoneId.trim(), session)).webhook_url);
    setToken(""); await Promise.all([reload(), onChange()]);
  });
  const known = ["slack", "telegram", "whatsapp"].includes(connection.provider);
  return (
    <div className="n-stack" style={{ gap: 8 }}>
      <Row title={name} sub={error ?? (loading ? st("bots.checking") : live ? st("bots.connectedTo", { account: String(data.account_label ?? data.account_id) }) : data?.status === "error" || data?.status === "expired" ? st("bots.signinStopped") : connection.purpose)}>
        {live ? known && <Button size="small" onClick={() => confirm({ title: st("bots.disconnectFromQ", { provider: name, name: item.name }), text: st("bots.stopsThere"), yes: st("bots.disconnect"), red: true, run: async () => { const result = await disconnectExtensionProvider(spaceId, projectId, item.instance_id, connection.id, session); await Promise.all([reload(), onChange()]); say(GONE[result.providerRevocation?.action_code ?? ""] ?? t("t.isDisconnected", { name })); } })}>{st("bots.disconnect")}</Button>
          : connection.provider === "slack" && <Button size="small" tone="line" busy={busy === "connect"} onClick={() => void connect()}>{st("bots.connect")}</Button>}
      </Row>
      {!live && !loading && (connection.provider === "telegram" || connection.provider === "whatsapp") && (
        <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void connect(); }}>
          <Field label={connection.provider === "telegram" ? st("bots.tokenBF") : st("bots.tokenMeta")}><Input type="password" autoComplete="new-password" value={token} onChange={(event) => setToken(event.target.value)} /></Field>
          {connection.provider === "whatsapp" && <Field label={st("bots.phoneId")} hint={st("bots.phoneId.h")}><Input inputMode="numeric" value={phoneId} onChange={(event) => setPhoneId(event.target.value)} /></Field>}
          <Button tone="line" type="submit" busy={busy === "connect"} disabled={!token.trim() || (connection.provider === "whatsapp" && !isPhoneNumberId(phoneId))} style={{ alignSelf: "flex-start" }}>{st("bots.connect")}</Button>
        </form>
      )}
      {hook && <Note tone="warn">{st("bots.metaHook")}<CopyText text={hook} label={st("bots.copyAddr")} /></Note>}
      {live && connection.provider === "slack" && (!rooms ? <Button size="small" tone="line" busy={busy === "rooms"} style={{ alignSelf: "flex-start" }} onClick={() => void act("rooms", async () => setRooms(await listExtensionSlackRoutes(spaceId, projectId, item.instance_id, connection.id, session)))}>{st("bots.chooseWhere")}</Button>
        : rooms.length === 0 ? <p className="n-small n-grey">{st("bots.slackAdd")}</p>
          : <><div className="n-stack" style={{ gap: 6 }}>{rooms.map((room) => <label key={room.id} className="n-line"><input type="checkbox" checked={picked.includes(room.id)} onChange={(event) => setPicked((now) => event.target.checked ? [...now, room.id] : now.filter((id) => id !== room.id))} />{room.private ? st("bots.privateRoom", { name: room.name }) : room.name}</label>)}</div>
            <Button size="small" tone="line" busy={busy === "save"} disabled={picked.length === 0} style={{ alignSelf: "flex-start" }} onClick={() => void act("save", async () => { await saveExtensionSlackRoutes(spaceId, projectId, item.instance_id, connection.id, picked, session); await reload(); }, st("bots.saved"))}>{st("bots.save")}</Button></>)}
      <Problem>{problem}</Problem>
    </div>
  );
}

const changes = (review: ProjectExtensionUpdateReview): string => {
  const added = [...review.permissions.added, ...review.capabilities.added], removed = [...review.permissions.removed, ...review.capabilities.removed];
  return [added.length ? st("bots.mayNewly", { list: added.map(words).join(", ") }) : "", removed.length ? st("bots.mayNoLonger", { list: removed.map(words).join(", ") }) : "", !added.length && !removed.length ? st("bots.maySame") : ""].filter(Boolean).join(" ");
};
type Versioned = Parameters<typeof projectExtensionRollbackReview>[1] & Pick<ChannelExtensionInstallation, "instance_id" | "extension_id" | "version" | "release_version"> & { generation?: number | undefined; manifest_sha256?: string | null | undefined };
export function Versions({ where, item, onChange }: { where: BotWhere; item: Versioned; onChange: () => Promise<void> }) {
  const { spaceId, session, projectId } = where;
  const { confirm, say } = useFeedback();
  const { data } = useLoad(() => listProjectExtensionReleases(spaceId, projectId, item.extension_id, session).catch(() => []), [spaceId, projectId, item.extension_id]);
  const [version, setVersion] = React.useState("");
  const [review, setReview] = React.useState<ProjectExtensionUpdateReview | null>(null);
  const { busy, error, act } = useAct();
  const others = (data ?? []).filter((release) => release.signatureValid && release.version !== item.version);
  if (others.length === 0) return null;
  const target = projectExtensionRollbackReview(others.find((release) => release.version === version), item);
  const added = [...(target?.addedPermissions ?? []), ...(target?.addedCapabilities ?? [])];
  return (
    <More title={st("bots.otherVersions")}>
      <Select aria-label={st("bots.version")} value={version} onChange={(event) => { setVersion(event.target.value); setReview(null); }}><option value="">{st("bots.chooseVersion")}</option>{others.map((release) => <option key={release.version} value={release.version}>{release.version}</option>)}</Select>
      {version && (!target || target.publisherRevoked) && <Note tone="warn">{target ? st("bots.untrusted") : st("bots.uncheckable")}</Note>}
      {review && <Note>{changes(review)}{review.apply_block_reason ? ` ${review.apply_block_reason}` : ""}<More title={st("bots.allDetails")}><pre className="n-pre" style={{ maxHeight: 220 }}>{JSON.stringify({ maker: review.candidate.publisher_id, permissions: review.permissions, capabilities: review.capabilities, resources: review.resource_requirements, dependencies: review.dependencies }, null, 2)}</pre></More></Note>}
      <div className="n-line">
        <Button size="small" tone="line" busy={busy === "review"} disabled={!version || !item.generation || !item.manifest_sha256 || !item.release_version} onClick={() => void act("review", async () => setReview(await reviewProjectExtensionUpdate(spaceId, projectId, item.instance_id, { candidateVersion: version, expectedGeneration: item.generation!, expectedCurrentVersion: item.release_version!, expectedManifestSha256: item.manifest_sha256! }, session)))}>{st("bots.seeChanges")}</Button>
        <Button size="small" tone="line" disabled={!target || target.publisherRevoked} onClick={() => confirm({ title: st("bots.useVersionQ", { version }), text: added.length ? st("bots.getsMore", { list: added.map(words).join(", ") }) : st("bots.talkTo"), yes: st("bots.useIt"), run: async () => { await rollbackProjectExtension(spaceId, projectId, item.extension_id, item.instance_id, item.release_version ?? null, version, added.length > 0, session); setVersion(""); await onChange(); say(t("t.versionOn", { version })); } })}>{st("bots.useIt")}</Button>
      </div>
      <Problem>{error}</Problem>
    </More>
  );
}

function Install({ where, items, onClose, onDone }: { where: BotWhere; items: ChannelExtensionInstallation[]; onClose: () => void; onDone: () => Promise<void> }) {
  const [form, setForm] = React.useState({ manifest: "", files: "", upgrade: false, reads: false, more: "" });
  const [scope, setScope] = React.useState<"PROJECT_BOUND" | "PROJECT_SHARED">("PROJECT_BOUND");
  const { busy, error, act } = useAct();
  const reads = fileAccess(form.manifest);
  const set = (patch: Partial<typeof form>) => setForm((now) => ({ ...now, ...patch }));
  const install = () => act("install", async () => {
    let manifest: { id?: string; declaredPermissions?: string[]; capabilityRequirements?: string[] }, files: Record<string, string> | undefined;
    try { manifest = JSON.parse(form.manifest) as typeof manifest; files = form.files.trim() ? JSON.parse(form.files) as Record<string, string> : undefined; }
    catch { throw new Error(st("bots.incomplete")); }
    const now = items.find((item) => item.extension_id === manifest?.id && item.scope === scope && (item.instance_key ?? "default") === "default");
    const added = now ? [...(manifest.declaredPermissions ?? []).filter((one) => !now.permissions?.includes(one)), ...(manifest.capabilityRequirements ?? []).filter((one) => !now.capabilities?.includes(one))] : [];
    // More rights than the installed version: say so first, install on the second press.
    if (added.length && form.more !== added.join()) { set({ more: added.join() }); return; }
    const result = await installProjectChannelExtension(where.spaceId, where.projectId, where.session, manifest, scope, files, form.upgrade, added.length > 0, form.reads);
    if (!result.installed) throw new Error(result.message ?? st("bots.installFail"));
    await onDone();
  });
  return (
    <Dialog wide title={st("bots.ad.dialog")} onClose={onClose}>
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void install(); }}>
        <p className="n-lead">{st("bots.ad.paste")}</p>
        <Segment label={st("bots.whoUse")} value={scope} onChange={setScope} options={[{ value: "PROJECT_BOUND", label: st("bots.onlyThisBot") }, { value: "PROJECT_SHARED", label: st("bots.everyoneBot") }]} />
        <Field label={st("bots.package")}><TextArea spellCheck={false} rows={5} value={form.manifest} onChange={(event) => set({ manifest: event.target.value, reads: false, more: "" })} /></Field>
        <Field label={st("bots.itsFiles")}><TextArea spellCheck={false} rows={3} value={form.files} onChange={(event) => set({ files: event.target.value })} /></Field>
        {reads.size > 0 && <label className="n-line"><input type="checkbox" checked={form.reads} onChange={(event) => set({ reads: event.target.checked })} />{reads.has("read_image") ? st("bots.mayPictures") : st("bots.mayText")}</label>}
        <label className="n-line"><input type="checkbox" checked={form.upgrade} onChange={(event) => set({ upgrade: event.target.checked })} />{st("bots.replaceOld")}</label>
        {form.more && <Note tone="warn">{st("bots.moreRights", { list: form.more.split(",").map(words).join(", ") })}</Note>}
        <Problem>{error}</Problem>
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>{st("bots.notNow")}</Button><Button size="big" tone="dark" type="submit" busy={busy !== null} disabled={!form.manifest.trim() || (reads.size > 0 && !form.reads)}>{st("bots.install")}</Button></div>
      </form>
    </Dialog>
  );
}
