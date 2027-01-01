"use client";

import { t as st } from "@/lib/i18n/screens/bots";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { createConnectorAlias, deleteConnectorAlias, getConnectorAliases, getTenantCustomOAuthRedirectUri, startTenantCustomOAuth, type ConnectorAlias, type ConnectorInfo } from "@/lib/api";
import { submitManualConnectorKey } from "@/lib/connectorActions";
import { Button, Dialog, Failed, Field, Input, Loading, More, Note, Row, Rows, Segment, Select, useFeedback, useLoad } from "../../../kit";
import { CopyText, errorText, Problem, useAct, useCall, words, type Where } from "../common";
import type { AccessBot } from "./Access";
import { appId, fullAddress, isAppId, splitList } from "./apps";

/** Apps that are not in the list: with a key, or a server of one's own. */
export function OwnApps({ spaceId, session, connectors, bots, again, onChange }: Where & { connectors: ConnectorInfo[]; bots: AccessBot[]; /** A server whose sign-in stopped working. */ again: string; onChange: () => Promise<void> }) {
  const byKey = connectors.filter((item) => item.status === "available" && !item.composio && !item.pipedream && !item.oauth);
  const [tab, setTab] = React.useState<"key" | "server">(byKey.length ? "key" : "server");
  React.useEffect(() => { if (again) setTab("server"); }, [again]);
  return (
    <>
      {byKey.length > 0 && <Segment label={st("bots.oa.how")} value={tab} onChange={setTab} options={[{ value: "key", label: st("bots.oa.key") }, { value: "server", label: st("bots.oa.server") }]} />}
      <div style={{ maxWidth: 480 }}>{tab === "key" ? <KeyForm spaceId={spaceId} session={session} apps={byKey} onChange={onChange} /> : <ServerForm key={again} spaceId={spaceId} session={session} again={again} />}</div>
      <More title={st("bots.oa.names")}><Aliases spaceId={spaceId} session={session} connectors={connectors} bots={bots} /></More>
    </>
  );
}

function KeyForm({ spaceId, session, apps, onChange }: Where & { apps: ConnectorInfo[]; onChange: () => Promise<void> }) {
  const [id, setId] = React.useState(apps[0]?.id ?? "");
  const [key, setKey] = React.useState("");
  const { busy, error, act } = useAct();
  const app = apps.find((item) => item.id === id);
  return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); if (app && key.trim()) void act("key", async () => { await submitManualConnectorKey(spaceId, session, app.id, key.trim()); setKey(""); await onChange(); }, st("bots.oa.connected", { name: app.name })); }}>
      <Field label={st("bots.app")}><Select value={id} onChange={(event) => setId(event.target.value)}>{apps.map((item) => <option key={item.id} value={item.id}>{item.connected ? st("bots.oa.sfx", { name: item.name }) : item.name}</option>)}</Select></Field>
      <Field label={st("bots.oa.keyFrom")}><Input type="password" autoComplete="off" placeholder={st("bots.oa.paste")} value={key} onChange={(event) => setKey(event.target.value)} /></Field>
      <p className="n-small n-grey">{st("bots.oa.locked")}</p>
      <Problem>{error}</Problem>
      <Button tone="line" type="submit" busy={busy !== null} disabled={!key.trim()} style={{ alignSelf: "flex-start" }}>{st("bots.connect")}</Button>
    </form>
  );
}

function ServerForm({ spaceId, session, again }: Where & { again: string }) {
  const [form, setForm] = React.useState({ name: again ? words(again) : "", mcp_url: "", client_id: "", client_secret: "", authorization_url: "", token_url: "", scopes: "" });
  const [back, setBack] = React.useState<{ id: string; address?: string } | null>(null);
  const [allow, setAllow] = React.useState(false);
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
        const { authorize_url } = await startTenantCustomOAuth(spaceId, session, { connector_id: id, display_name: form.name.trim(), client_id: form.client_id.trim(), client_secret: form.client_secret.trim(), authorization_url: fullAddress(form.authorization_url), token_url: fullAddress(form.token_url), mcp_url: fullAddress(form.mcp_url), scopes: splitList(form.scopes), approve_hosts: allow }, window.location.href);
        window.location.assign(authorize_url);
      });
    }}>
      {text("name", st("bots.name"), { placeholder: st("bots.oa.booking"), readOnly: Boolean(again) })}
      {text("mcp_url", st("bots.oa.mcp"), { inputMode: "url", placeholder: "mcp.example.com" }, st("bots.oa.mcp.h"))}
      {back?.address && <div className="n-field"><span>{st("bots.oa.return")}</span><CopyText text={back.address} label={st("bots.oa.copyReturn")} /></div>}
      {text("client_id", st("bots.oa.clientId"))}
      {text("client_secret", st("bots.oa.secret"), { type: "password" })}
      {text("authorization_url", st("bots.oa.authUrl"), { inputMode: "url" })}
      {text("token_url", st("bots.oa.tokenUrl"), { inputMode: "url" })}
      {text("scopes", st("bots.oa.scopes"), { placeholder: "read write" }, st("bots.oa.scopes.h"))}
      <label className="n-line"><input type="checkbox" checked={allow} onChange={(event) => setAllow(event.target.checked)} />{st("bots.oa.allow")}</label>
      <p className="n-small n-grey">{st("bots.oa.ownersOnly")}</p>
      <Problem>{error}</Problem>
      <Button tone="line" type="submit" busy={busy !== null} disabled={!ready} style={{ alignSelf: "flex-start" }}>{st("bots.oa.signConnect")}</Button>
    </form>
  );
}

const SCOPES = [{ value: "space", get label() { return st("bots.sc.space"); } }, { value: "project", get label() { return st("bots.sc.project"); } }, { value: "user", get label() { return st("bots.sc.user"); } }] as const;
type Scope = (typeof SCOPES)[number]["value"];
const pending = (cause: unknown): string => /cleanup_pending/.test(cause instanceof Error ? cause.message : "") ? st("bots.oa.cleanup")
  : /sync_pending/.test(cause instanceof Error ? cause.message : "") ? st("bots.oa.sync") : errorText(cause);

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
  const add = () => act("add", async () => { await createConnectorAlias(spaceId, { alias: form.name, scope: form.scope, connector_name: form.app, ...(form.scope === "project" ? { project_id: form.bot } : {}) }, session); setForm((now) => ({ ...now, name: "" })); await reload(); }, st("bots.oa.nameAdded"));
  return (
    <>
      <p className="n-grey">{st("bots.oa.steady")}</p>
      {data.length > 0 && <Rows>{data.map((alias) => (
        <Row key={alias.id} title={alias.alias} sub={((who: string) => alias.agentport_status === "active" ? st("bots.oa.aliasSub", { who }) : who)(alias.scope === "space" ? st("bots.sc.space") : alias.scope === "project" ? bots.find((bot) => bot.id === alias.project_id)?.name ?? st("bots.sc.project") : st("bots.onlyYou"))}>
          <Button size="small" onClick={() => setSharing(alias)}>AgentPort</Button>
          <Button size="small" onClick={() => confirm({ title: st("bots.oa.rmQ", { name: alias.alias }), text: st("bots.oa.rmText"), yes: st("bots.remove"), red: true, run: async () => { try { await deleteConnectorAlias(spaceId, alias.id, session); } catch (cause) { throw new Error(pending(cause)); } await reload(); say(t("t.nameRemoved")); } })}>{st("bots.remove")}</Button>
        </Row>
      ))}</Rows>}
      {connected.length === 0 ? <p className="n-small n-grey">{st("bots.oa.first")}</p> : (
        <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void add(); }}>
          <div className="n-grid">
            <Field label={st("bots.name")}><Input placeholder="main_inbox" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value.toLowerCase().replace(/[\s-]+/g, "_").replace(/[^a-z0-9_]/g, "") })} /></Field>
            <Field label={st("bots.app")}><Select value={form.app} onChange={(event) => setForm({ ...form, app: event.target.value })}><option value="">{st("bots.oa.chooseApp")}</option>{connected.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select></Field>
            <Field label={st("bots.oa.whoUse")}><Select value={form.scope} onChange={(event) => setForm({ ...form, scope: event.target.value as Scope })}>{SCOPES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</Select></Field>
            {form.scope === "project" && <Field label={st("bots.botLbl")}><Select value={form.bot} onChange={(event) => setForm({ ...form, bot: event.target.value })}><option value="">{st("bots.chooseBot")}</option>{bots.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}</Select></Field>}
          </div>
          <Problem>{problem}</Problem>
          <Button tone="line" type="submit" busy={busy === "add"} disabled={form.name.length < 2 || !form.app || (form.scope === "project" && !form.bot)} style={{ alignSelf: "flex-start" }}>{st("bots.oa.addName")}</Button>
        </form>
      )}
      {owner && <Button tone="line" style={{ alignSelf: "flex-start" }} onClick={() => confirm({ title: st("bots.oa.apQ"), text: st("bots.oa.apText"), yes: st("bots.disconnect"), red: true, run: async () => {
        let left = 0;
        try { left = (await call<{ cleanupPending?: number }>("userport-agentport-owner-unlink", { owner_link_id: owner }, true)).cleanupPending ?? 0; } catch (cause) { throw new Error(pending(cause)); }
        await reload(); say(left ? t("t.disconnectCleanup") : t("t.isDisconnected", { name: "AgentPort" }));
      } })}>{st("bots.oa.apBtn")}</Button>}
      {sharing && <ShareTools spaceId={spaceId} session={session} projectId={sharing.scope === "project" ? sharing.project_id ?? undefined : undefined} alias={sharing} onClose={() => setSharing(null)} onChange={reload} />}
    </>
  );
}

function ShareTools({ alias, onClose, onChange, ...where }: Where & { alias: ConnectorAlias; onClose: () => void; onChange: () => Promise<void> }) {
  const call = useCall(where);
  const { say } = useFeedback();
  const { data, error, reload } = useLoad(() => call<{ tools: Array<{ name: string }> }>("userport-agentport-discover", { alias_id: alias.id }, true), [alias.id], { live: false });
  const [off, setOff] = React.useState<string[]>([]);
  const { busy, error: problem, act } = useAct();
  const names = data?.tools.map((tool) => tool.name) ?? [];
  const on = names.filter((name) => !off.includes(name));
  const send = (key: string, args: Record<string, unknown>, done: string) => act(key, async () => { try { await call(`userport-agentport-${key}`, { alias_id: alias.id, ...args }, true); } catch (cause) { throw new Error(pending(cause)); } await onChange(); say(done); onClose(); });
  return (
    <Dialog title={st("bots.st.title", { name: alias.alias })} onClose={onClose}>
      <p className="n-lead">{st("bots.st.lead")}</p>
      {alias.agentport_operations?.length ? <p className="n-small n-grey">{st("bots.st.now", { list: alias.agentport_operations.map(words).join(", ") })}</p> : null}
      {error ? <Failed onRetry={() => void reload()}>{error}</Failed> : !data ? <Loading rows={2} /> : names.length === 0 ? <Note>{st("bots.st.nothing")}</Note>
        : <div className="n-stack" style={{ gap: 8 }}>{names.map((name) => <label key={name} className="n-line"><input type="checkbox" checked={on.includes(name)} onChange={(event) => setOff((now) => event.target.checked ? now.filter((item) => item !== name) : [...now, name])} />{words(name)}</label>)}</div>}
      <Problem>{problem}</Problem>
      <div className="n-dialog-end">
        {alias.agentport_status === "active" && alias.agentport_owner_link_status === "active" && <Button size="big" busy={busy === "revoke"} disabled={busy !== null} onClick={() => void send("revoke", {}, st("bots.noLongerShared"))}>{st("bots.stopSharing")}</Button>}
        <Button size="big" tone="dark" busy={busy === "sync"} disabled={busy !== null || on.length === 0} onClick={() => void send("sync", { tool_names: on }, st("bots.shared"))}>{st("bots.share")}</Button>
      </div>
    </Dialog>
  );
}
