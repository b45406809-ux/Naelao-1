"use client";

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
      <p className="n-grey">An add-on answers clients on a channel. Without one, their messages wait for you in the inbox.</p>
      {data.items.length > 0 && <Rows>{data.items.map((item) => (
        <React.Fragment key={item.instance_id}>
          <Row title={item.name} sub={[item.status === "active" ? "On" : "Paused", item.scope === "PROJECT_SHARED" && "for the people here too", item.version && `version ${item.version}`].filter(Boolean).join(", ")} onOpen={() => setOpen(open === item.instance_id ? null : item.instance_id)}>
            <Switch on={item.status === "active"} disabled={busy !== null} label={`${item.name} is on`} onChange={(on) => void act("switch", async () => { await setProjectExtensionEnabled(spaceId, projectId, item.instance_id, session, on); await refresh(); }, on ? `${item.name} is on` : `${item.name} is paused`)} />
            <Menu label={`More for ${item.name}`} items={[{ label: "Remove", icon: "trash", bad: true, onSelect: () => confirm({ title: `Remove ${item.name}?`, text: "It stops answering clients, and its accounts are disconnected.", yes: "Remove", red: true, run: async () => { await removeChannelExtension(spaceId, projectId, item.instance_id, session); await refresh(); say(t("t.isRemoved", { name: item.name })); } }) }]} />
          </Row>
          {open === item.instance_id && item.status === "active" && <Addon where={{ spaceId, session, projectId }} item={item} onChange={refresh} />}
        </React.Fragment>
      ))}</Rows>}
      {left.length > 0 && <Rows label="Still to clean up">{left.map((item) => <Row key={item.operation_id} title={channelName(item.provider)} sub={item.status === "pending" ? "Removed here. The other company hasn't confirmed yet." : "Removed here. Also remove the access in your account there."}>{item.status === "pending" && <Button size="small" tone="line" busy={busy === item.operation_id} onClick={() => void act(item.operation_id, async () => { await retryExtensionProviderRevocation(spaceId, projectId, item.operation_id, session); await reload(); }, "Tried again")}>Try again</Button>}</Row>)}</Rows>}
      <Problem>{problem}</Problem>
      <Button tone="line" icon="plus" style={{ alignSelf: "flex-start" }} onClick={() => setAdding(true)}>Add one</Button>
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
      {item.channels.some((channel) => channel.attachment_access?.mode === "read_text") && <p className="n-small n-grey">It may read the text in files clients send.</p>}
      {item.channels.some((channel) => channel.attachment_access?.mode === "read_image") && <p className="n-small n-grey">It may look at pictures clients send.</p>}
      {(item.connections ?? []).map((connection) => <Account key={connection.id} where={where} item={item} connection={connection} onChange={onChange} />)}
      {kept && <Row title="What it remembers" sub={kept.activeConversations ? `${kept.activeConversations} conversations${kept.nextExpiryAt ? `, the first is forgotten ${moment(kept.nextExpiryAt)}` : ""}` : "Nothing yet"}>{kept.activeConversations > 0 && <Button size="small" onClick={() => confirm({ title: "Forget everything?", text: "It starts fresh with every client. The messages themselves stay.", yes: "Forget", red: true, run: async () => { await clearChannelExtensionSessionState(spaceId, projectId, item.instance_id, session); await reload(); say(t("t.forgotten")); } })}>Forget</Button>}</Row>}
      <Versions where={where} item={item} onChange={onChange} />
    </div>
  );
}

const GONE: Record<string, string> = {
  slack_token_revoked: "Slack is disconnected", telegram_webhook_deleted: "Disconnected. Also remove the token in BotFather if you won't use it again.", shared_telegram_webhook_retained: "Disconnected here. Another add-on still uses this Telegram bot.",
  whatsapp_subscription_removed: "Disconnected. Also remove the token in Meta if you won't use it again.", shared_whatsapp_subscription_retained: "Disconnected here. Another add-on still uses this WhatsApp number.",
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
    if (query.has("extension_connection_error")) setError("Slack wasn't connected. Try again.");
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
      <Row title={name} sub={error ?? (loading ? "Checking" : live ? `Connected to ${data.account_label ?? data.account_id}` : data?.status === "error" || data?.status === "expired" ? "The sign-in stopped working" : connection.purpose)}>
        {live ? known && <Button size="small" onClick={() => confirm({ title: `Disconnect ${name} from ${item.name}?`, text: "It stops answering there.", yes: "Disconnect", red: true, run: async () => { const result = await disconnectExtensionProvider(spaceId, projectId, item.instance_id, connection.id, session); await Promise.all([reload(), onChange()]); say(GONE[result.providerRevocation?.action_code ?? ""] ?? t("t.isDisconnected", { name })); } })}>Disconnect</Button>
          : connection.provider === "slack" && <Button size="small" tone="line" busy={busy === "connect"} onClick={() => void connect()}>Connect</Button>}
      </Row>
      {!live && !loading && (connection.provider === "telegram" || connection.provider === "whatsapp") && (
        <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void connect(); }}>
          <Field label={connection.provider === "telegram" ? "Token from BotFather" : "Meta access token"}><Input type="password" autoComplete="new-password" value={token} onChange={(event) => setToken(event.target.value)} /></Field>
          {connection.provider === "whatsapp" && <Field label="Phone number ID" hint="Only digits. Meta shows it next to the number."><Input inputMode="numeric" value={phoneId} onChange={(event) => setPhoneId(event.target.value)} /></Field>}
          <Button tone="line" type="submit" busy={busy === "connect"} disabled={!token.trim() || (connection.provider === "whatsapp" && !isPhoneNumberId(phoneId))} style={{ alignSelf: "flex-start" }}>Connect</Button>
        </form>
      )}
      {hook && <Note tone="warn">One more step. In your Meta app, set this as the webhook address.<CopyText text={hook} label="Copy the address" /></Note>}
      {live && connection.provider === "slack" && (!rooms ? <Button size="small" tone="line" busy={busy === "rooms"} style={{ alignSelf: "flex-start" }} onClick={() => void act("rooms", async () => setRooms(await listExtensionSlackRoutes(spaceId, projectId, item.instance_id, connection.id, session)))}>Choose where it answers</Button>
        : rooms.length === 0 ? <p className="n-small n-grey">Add the bot to a Slack channel first.</p>
          : <><div className="n-stack" style={{ gap: 6 }}>{rooms.map((room) => <label key={room.id} className="n-line"><input type="checkbox" checked={picked.includes(room.id)} onChange={(event) => setPicked((now) => event.target.checked ? [...now, room.id] : now.filter((id) => id !== room.id))} />{room.name}{room.private ? " (private)" : ""}</label>)}</div>
            <Button size="small" tone="line" busy={busy === "save"} disabled={picked.length === 0} style={{ alignSelf: "flex-start" }} onClick={() => void act("save", async () => { await saveExtensionSlackRoutes(spaceId, projectId, item.instance_id, connection.id, picked, session); await reload(); }, "Saved")}>Save</Button></>)}
      <Problem>{problem}</Problem>
    </div>
  );
}

const changes = (review: ProjectExtensionUpdateReview): string => {
  const added = [...review.permissions.added, ...review.capabilities.added], removed = [...review.permissions.removed, ...review.capabilities.removed];
  return [added.length ? `It may newly: ${added.map(words).join(", ")}.` : "", removed.length ? `It may no longer: ${removed.map(words).join(", ")}.` : "", !added.length && !removed.length ? "It may do the same as now." : ""].filter(Boolean).join(" ");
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
    <More title="Other versions">
      <Select aria-label="Version" value={version} onChange={(event) => { setVersion(event.target.value); setReview(null); }}><option value="">Choose a version</option>{others.map((release) => <option key={release.version} value={release.version}>{release.version}</option>)}</Select>
      {version && (!target || target.publisherRevoked) && <Note tone="warn">{target ? "Its maker is no longer trusted here, so you can't use this version." : "This version can't be checked, so you can't use it."}</Note>}
      {review && <Note>{changes(review)}{review.apply_block_reason ? ` ${review.apply_block_reason}` : ""}<More title="All details"><pre className="n-pre" style={{ maxHeight: 220 }}>{JSON.stringify({ maker: review.candidate.publisher_id, permissions: review.permissions, capabilities: review.capabilities, resources: review.resource_requirements, dependencies: review.dependencies }, null, 2)}</pre></More></Note>}
      <div className="n-line">
        <Button size="small" tone="line" busy={busy === "review"} disabled={!version || !item.generation || !item.manifest_sha256 || !item.release_version} onClick={() => void act("review", async () => setReview(await reviewProjectExtensionUpdate(spaceId, projectId, item.instance_id, { candidateVersion: version, expectedGeneration: item.generation!, expectedCurrentVersion: item.release_version!, expectedManifestSha256: item.manifest_sha256! }, session)))}>See what changes</Button>
        <Button size="small" tone="line" disabled={!target || target.publisherRevoked} onClick={() => confirm({ title: `Use version ${version}?`, text: added.length ? `It gets to do more than now: ${added.map(words).join(", ")}.` : "Clients talk to this version from now on.", yes: "Use it", run: async () => { await rollbackProjectExtension(spaceId, projectId, item.extension_id, item.instance_id, item.release_version ?? null, version, added.length > 0, session); setVersion(""); await onChange(); say(t("t.versionOn", { version })); } })}>Use it</Button>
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
    catch { throw new Error("That text isn't complete. Copy the whole package again."); }
    const now = items.find((item) => item.extension_id === manifest?.id && item.scope === scope && (item.instance_key ?? "default") === "default");
    const added = now ? [...(manifest.declaredPermissions ?? []).filter((one) => !now.permissions?.includes(one)), ...(manifest.capabilityRequirements ?? []).filter((one) => !now.capabilities?.includes(one))] : [];
    // More rights than the installed version: say so first, install on the second press.
    if (added.length && form.more !== added.join()) { set({ more: added.join() }); return; }
    const result = await installProjectChannelExtension(where.spaceId, where.projectId, where.session, manifest, scope, files, form.upgrade, added.length > 0, form.reads);
    if (!result.installed) throw new Error(result.message ?? "It couldn't be installed. Ask its maker for help.");
    await onDone();
  });
  return (
    <Dialog wide title="Add an add-on" onClose={onClose}>
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void install(); }}>
        <p className="n-lead">Paste the package its maker gave you.</p>
        <Segment label="Who can use it" value={scope} onChange={setScope} options={[{ value: "PROJECT_BOUND", label: "Only this bot" }, { value: "PROJECT_SHARED", label: "Everyone who uses this bot" }]} />
        <Field label="Package"><TextArea spellCheck={false} rows={5} value={form.manifest} onChange={(event) => set({ manifest: event.target.value, reads: false, more: "" })} /></Field>
        <Field label="Its files (optional)"><TextArea spellCheck={false} rows={3} value={form.files} onChange={(event) => set({ files: event.target.value })} /></Field>
        {reads.size > 0 && <label className="n-line"><input type="checkbox" checked={form.reads} onChange={(event) => set({ reads: event.target.checked })} />{reads.has("read_image") ? "It may look at pictures clients send" : "It may read the text in files clients send"}</label>}
        <label className="n-line"><input type="checkbox" checked={form.upgrade} onChange={(event) => set({ upgrade: event.target.checked })} />Replace an older version</label>
        {form.more && <Note tone="warn">This version may do more than the one you have: {form.more.split(",").map(words).join(", ")}. Press Install again if that's fine.</Note>}
        <Problem>{error}</Problem>
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>Not now</Button><Button size="big" tone="dark" type="submit" busy={busy !== null} disabled={!form.manifest.trim() || (reads.size > 0 && !form.reads)}>Install</Button></div>
      </form>
    </Dialog>
  );
}
