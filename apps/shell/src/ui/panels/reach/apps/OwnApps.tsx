"use client";

import * as React from "react";
import { createConnectorAlias, deleteConnectorAlias, getConnectorAliases, getCustomAppsNeedingReconnect, getTenantCustomOAuthRedirectUri, startTenantCustomOAuth, type ConnectorAlias, type ConnectorInfo } from "@/lib/api";
import { submitManualConnectorKey } from "@/lib/connectorActions";
import { Button, Dialog, Failed, Field, Input, Loading, More, Note, Row, Rows, Segment, Select, useFeedback, useLoad } from "../../../kit";
import { CopyText, errorText, Problem, useAct, useCall, words, type Where } from "../common";
import type { AccessBot } from "./Access";
import { appId, fullAddress, isAppId, splitList } from "./apps";

/** Apps that are not in the list: with a key, or a server of one's own. */
export function OwnApps({ spaceId, session, connectors, bots, onChange }: Where & { connectors: ConnectorInfo[]; bots: AccessBot[]; onChange: () => Promise<void> }) {
  const byKey = connectors.filter((item) => item.status === "available" && !item.composio && !item.pipedream && !item.oauth);
  const [tab, setTab] = React.useState<"key" | "server">(byKey.length ? "key" : "server");
  const { data: broken } = useLoad(() => getCustomAppsNeedingReconnect(spaceId, session), [spaceId, session]);
  const [again, setAgain] = React.useState("");
  return (
    <>
      {broken?.map((id) => <Note key={id} tone="warn"><span className="n-line">{words(id)} no longer accepts its sign-in.<Button size="small" tone="line" onClick={() => { setAgain(id); setTab("server"); }}>Sign in again</Button></span></Note>)}
      {byKey.length > 0 && <Segment label="How to connect it" value={tab} onChange={setTab} options={[{ value: "key", label: "Key" }, { value: "server", label: "Server" }]} />}
      <div style={{ maxWidth: 480 }}>{tab === "key" ? <KeyForm spaceId={spaceId} session={session} apps={byKey} onChange={onChange} /> : <ServerForm key={again} spaceId={spaceId} session={session} again={again} />}</div>
      <More title="Names for workflows"><Aliases spaceId={spaceId} session={session} connectors={connectors} bots={bots} /></More>
    </>
  );
}

function KeyForm({ spaceId, session, apps, onChange }: Where & { apps: ConnectorInfo[]; onChange: () => Promise<void> }) {
  const [id, setId] = React.useState(apps[0]?.id ?? "");
  const [key, setKey] = React.useState("");
  const { busy, error, act } = useAct();
  const app = apps.find((item) => item.id === id);
  return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); if (app && key.trim()) void act("key", async () => { await submitManualConnectorKey(spaceId, session, app.id, key.trim()); setKey(""); await onChange(); }, `${app.name} is connected`); }}>
      <Field label="App"><Select value={id} onChange={(event) => setId(event.target.value)}>{apps.map((item) => <option key={item.id} value={item.id}>{item.name}{item.connected ? " (connected)" : ""}</option>)}</Select></Field>
      <Field label="Key from the app"><Input type="password" autoComplete="off" placeholder="Paste it here" value={key} onChange={(event) => setKey(event.target.value)} /></Field>
      <p className="n-small n-grey">Keys stay locked away. Bots never see them.</p>
      <Problem>{error}</Problem>
      <Button tone="line" type="submit" busy={busy !== null} disabled={!key.trim()} style={{ alignSelf: "flex-start" }}>Connect</Button>
    </form>
  );
}

function ServerForm({ spaceId, session, again }: Where & { again: string }) {
  const [form, setForm] = React.useState({ name: again ? words(again) : "", mcp_url: "", client_id: "", client_secret: "", authorization_url: "", token_url: "", scopes: "" });
  const [back, setBack] = React.useState<{ id: string; address?: string } | null>(null);
  const { busy, error, act } = useAct();
  const set = (patch: Partial<typeof form>) => setForm((now) => ({ ...now, ...patch }));
  const id = again || appId(form.name);
  // The app has to know this address before it lets anyone sign in, and it depends on the name.
  React.useEffect(() => {
    if (!isAppId(id)) { setBack(null); return; }
    let stale = false;
    const timer = window.setTimeout(() => void getTenantCustomOAuthRedirectUri(spaceId, session, id).then((next) => { if (!stale) setBack({ id, address: next.redirect_uri }); }, () => { if (!stale) setBack({ id }); }), 400);
    return () => { stale = true; window.clearTimeout(timer); };
  }, [id, spaceId, session]);
  const ready = isAppId(id) && [form.name, form.mcp_url, form.client_id, form.client_secret, form.authorization_url, form.token_url].every((value) => value.trim());
  const text = (key: keyof typeof form, label: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}, hint?: string) => <Field label={label} hint={hint}><Input autoComplete="off" {...extra} value={form[key]} onChange={(event) => set({ [key]: event.target.value })} /></Field>;
  return (
    <form className="n-stack" onSubmit={(event) => {
      event.preventDefault();
      if (ready) void act("server", async () => {
        const { authorize_url } = await startTenantCustomOAuth(spaceId, session, { connector_id: id, display_name: form.name.trim(), client_id: form.client_id.trim(), client_secret: form.client_secret.trim(), authorization_url: fullAddress(form.authorization_url), token_url: fullAddress(form.token_url), mcp_url: fullAddress(form.mcp_url), scopes: splitList(form.scopes) }, window.location.href);
        window.location.assign(authorize_url);
      });
    }}>
      {text("name", "Name", { placeholder: "Booking system", readOnly: Boolean(again) })}
      {text("mcp_url", "Address of its MCP server", { inputMode: "url", placeholder: "mcp.example.com" }, "The app's help pages or its developer can give you this.")}
      {back?.address && <div className="n-field"><span>Return address to add in the app</span><CopyText text={back.address} label="Copy the return address" /></div>}
      {text("client_id", "Client ID")}
      {text("client_secret", "Client secret", { type: "password" })}
      {text("authorization_url", "Sign-in address", { inputMode: "url" })}
      {text("token_url", "Token address", { inputMode: "url" })}
      {text("scopes", "What it may do", { placeholder: "read write" }, "The app's own words for it, with spaces between. You can leave this empty.")}
      <p className="n-small n-grey">Only owners and admins can add one. The addresses must be allowed in this Space's web access rules.</p>
      <Problem>{error}</Problem>
      <Button tone="line" type="submit" busy={busy !== null} disabled={!ready} style={{ alignSelf: "flex-start" }}>Sign in and connect</Button>
    </form>
  );
}

const SCOPES = [{ value: "space", label: "Space bot and the bots allowed to use it" }, { value: "project", label: "One bot" }, { value: "user", label: "Only me" }] as const;
type Scope = (typeof SCOPES)[number]["value"];
const pending = (cause: unknown): string => /cleanup_pending/.test(cause instanceof Error ? cause.message : "") ? "Sharing is stopped, and the clean-up is still running. Try again in a few minutes."
  : /sync_pending/.test(cause instanceof Error ? cause.message : "") ? "A change is still being saved. Try again in a few minutes." : errorText(cause);

/** A steady name for an app, so a workflow keeps working when the account behind it changes. */
function Aliases({ spaceId, session, connectors, bots }: Where & { connectors: ConnectorInfo[]; bots: AccessBot[] }) {
  const call = useCall({ spaceId, session });
  const { say, confirm } = useFeedback();
  const { data, error, reload } = useLoad(() => getConnectorAliases(spaceId, session), [spaceId, session]);
  const [form, setForm] = React.useState<{ name: string; app: string; scope: Scope; bot: string }>({ name: "", app: "", scope: "space", bot: "" });
  const [sharing, setSharing] = React.useState<ConnectorAlias | null>(null);
  const { busy, error: problem, act } = useAct();
  const connected = connectors.filter((item) => item.connected);
  if (error) return <Failed onRetry={() => void reload()}>{error}</Failed>;
  if (!data) return <Loading rows={1} />;
  const owner = data.find((item) => item.agentport_owner_link_status === "active" && item.agentport_owner_link_id)?.agentport_owner_link_id;
  const add = () => act("add", async () => { await createConnectorAlias(spaceId, { alias: form.name, scope: form.scope, connector_name: form.app, ...(form.scope === "project" ? { project_id: form.bot } : {}) }, session); setForm((now) => ({ ...now, name: "" })); await reload(); }, "Name added");
  return (
    <>
      <p className="n-grey">Give an app a steady name, such as main_inbox. Workflows keep working when you switch the account behind it.</p>
      {data.length > 0 && <Rows>{data.map((alias) => (
        <Row key={alias.id} title={alias.alias} sub={`${alias.scope === "space" ? "Space bot and the bots allowed to use it" : alias.scope === "project" ? bots.find((bot) => bot.id === alias.project_id)?.name ?? "One bot" : "Only you"}${alias.agentport_status === "active" ? ", shared with AgentPort" : ""}`}>
          <Button size="small" onClick={() => setSharing(alias)}>AgentPort</Button>
          <Button size="small" onClick={() => confirm({ title: `Remove the name ${alias.alias}?`, text: "Workflows that use this name stop working. The app stays connected.", yes: "Remove", red: true, run: async () => { try { await deleteConnectorAlias(spaceId, alias.id, session); } catch (cause) { throw new Error(pending(cause)); } await reload(); say("Name removed"); } })}>Remove</Button>
        </Row>
      ))}</Rows>}
      {connected.length === 0 ? <p className="n-small n-grey">Connect an app first. Then you can name it here.</p> : (
        <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void add(); }}>
          <div className="n-grid">
            <Field label="Name"><Input placeholder="main_inbox" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value.toLowerCase().replace(/[\s-]+/g, "_").replace(/[^a-z0-9_]/g, "") })} /></Field>
            <Field label="App"><Select value={form.app} onChange={(event) => setForm({ ...form, app: event.target.value })}><option value="">Choose an app</option>{connected.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select></Field>
            <Field label="Who may use it"><Select value={form.scope} onChange={(event) => setForm({ ...form, scope: event.target.value as Scope })}>{SCOPES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</Select></Field>
            {form.scope === "project" && <Field label="Bot"><Select value={form.bot} onChange={(event) => setForm({ ...form, bot: event.target.value })}><option value="">Choose a bot</option>{bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}</Select></Field>}
          </div>
          <Problem>{problem}</Problem>
          <Button tone="line" type="submit" busy={busy === "add"} disabled={form.name.length < 2 || !form.app || (form.scope === "project" && !form.bot)} style={{ alignSelf: "flex-start" }}>Add name</Button>
        </form>
      )}
      {owner && <Button tone="line" style={{ alignSelf: "flex-start" }} onClick={() => confirm({ title: "Disconnect AgentPort everywhere?", text: "This stops every app you share with AgentPort, in all your Spaces.", yes: "Disconnect", red: true, run: async () => {
        let left = 0;
        try { left = (await call<{ cleanupPending?: number }>("userport-agentport-owner-unlink", { owner_link_id: owner }, true)).cleanupPending ?? 0; } catch (cause) { throw new Error(pending(cause)); }
        await reload(); say(left ? "Disconnected. The last clean-up is still running." : "AgentPort is disconnected");
      } })}>Disconnect AgentPort everywhere</Button>}
      {sharing && <ShareTools spaceId={spaceId} session={session} projectId={sharing.scope === "project" ? sharing.project_id ?? undefined : undefined} alias={sharing} onClose={() => setSharing(null)} onChange={reload} />}
    </>
  );
}

function ShareTools({ alias, onClose, onChange, ...where }: Where & { alias: ConnectorAlias; onClose: () => void; onChange: () => Promise<void> }) {
  const call = useCall(where);
  const { say } = useFeedback();
  const { data, error, reload } = useLoad(() => call<{ tools: Array<{ name: string }> }>("userport-agentport-discover", { alias_id: alias.id }, true), [alias.id]);
  const [off, setOff] = React.useState<string[]>([]);
  const { busy, error: problem, act } = useAct();
  const names = data?.tools.map((tool) => tool.name) ?? [];
  const on = names.filter((name) => !off.includes(name));
  const send = (key: string, args: Record<string, unknown>, done: string) => act(key, async () => { try { await call(`userport-agentport-${key}`, { alias_id: alias.id, ...args }, true); } catch (cause) { throw new Error(pending(cause)); } await onChange(); say(done); onClose(); });
  return (
    <Dialog title={`Share ${alias.alias} with AgentPort`} onClose={onClose}>
      <p className="n-lead">Choose what bots on AgentPort may do with it. The sign-in itself stays here.</p>
      {alias.agentport_operations?.length ? <p className="n-small n-grey">Shared now: {alias.agentport_operations.map(words).join(", ")}</p> : null}
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading rows={2} /> : names.length === 0 ? <Note>This app has nothing to share yet.</Note>
        : <div className="n-stack" style={{ gap: 8 }}>{names.map((name) => <label key={name} className="n-line"><input type="checkbox" checked={on.includes(name)} onChange={(event) => setOff((now) => event.target.checked ? now.filter((item) => item !== name) : [...now, name])} />{words(name)}</label>)}</div>}
      <Problem>{problem}</Problem>
      <div className="n-dialog-end">
        {alias.agentport_status === "active" && alias.agentport_owner_link_status === "active" && <Button size="big" busy={busy === "revoke"} disabled={busy !== null} onClick={() => void send("revoke", {}, "No longer shared")}>Stop sharing</Button>}
        <Button size="big" tone="dark" busy={busy === "sync"} disabled={busy !== null || on.length === 0} onClick={() => void send("sync", { tool_names: on }, "Shared")}>Share</Button>
      </div>
    </Dialog>
  );
}
