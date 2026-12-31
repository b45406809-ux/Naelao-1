"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { API_URL } from "@/lib/api/core";
import { createApiKey, getApiKeyUsage, listApiKeys, revokeApiKey, rotateApiKey, type ApiKey, type ApiKeyScope, type NewApiKey } from "@/lib/api/api-keys";
import { Button, Dialog, Empty, Failed, Field, Input, Loading, Menu, More, Note, PanelHead, Row, Rows, Select, Switch, plainError, useFeedback, useLoad } from "../kit";
import { useShell } from "../shell/ShellData";
import type { PanelProps } from "./registry";

const CAN: ReadonlyArray<{ scope: ApiKeyScope; label: string }> = [
  { scope: "bots:read", label: "See the list of bots" },
  { scope: "messages:send", label: "Send messages to a bot" },
  { scope: "messages:read", label: "Read the replies" },
  { scope: "usage:read", label: "Read its own usage" },
];

export default function ApiKeys({ spaceId, session, small }: PanelProps) {
  const { space, bots, spaceBot } = useShell();
  const owner = space?.role === "owner";
  const keys = useLoad(async () => owner ? listApiKeys(spaceId, session) : [], [spaceId, owner]);
  const [creating, setCreating] = React.useState(false);
  const [shown, setShown] = React.useState<NewApiKey | null>(null);
  const [failed, setFailed] = React.useState<string | null>(null);
  const { confirm } = useFeedback();
  const everyone = [...(spaceBot ? [spaceBot] : []), ...bots].filter((bot) => bot.status !== "archived");
  const botName = (id: string | null) => id === null ? "All bots" : everyone.find((bot) => bot.id === id)?.name ?? "A removed bot";
  const active = (keys.data ?? []).filter((key) => key.status === "active");

  if (!owner) return <><PanelHead title="API keys" /><p className="n-grey">Only the owner can manage API keys.</p></>;
  if (small) return <><PanelHead title="API keys" /><p className="n-grey">{keys.data ? `${active.length} active` : "Loading"}</p></>;

  const act = async (work: () => Promise<unknown>) => {
    setFailed(null);
    try { await work(); await keys.reload(); } catch (cause) { setFailed(plainError(cause)); }
  };

  return (
    <>
      <PanelHead title="API keys" lead="Let your own programs talk to your bots. There are none until you create one."><Button onClick={() => setCreating(true)}>Create key</Button></PanelHead>
      {failed && <Note tone="bad">{failed}</Note>}
      {keys.error ? <Failed onRetry={() => void keys.reload()}>The keys did not load.</Failed> : !keys.data ? <Loading /> : !active.length ? <Empty title="No keys yet" /> : (
        <Rows label="Active keys">{active.map((key) => <KeyRow key={key.id} item={key} bot={botName(key.bot_id)} spaceId={spaceId} session={session}
          onRotate={() => confirm({ title: `Replace the secret of ${key.name}?`, text: "The old secret stops working at once.", yes: "Replace", run: () => act(async () => setShown(await rotateApiKey(spaceId, key.id, session))) })}
          onRevoke={() => confirm({ title: `Revoke ${key.name}?`, text: "Programs using this key stop working at once.", yes: "Revoke", red: true, run: () => act(() => revokeApiKey(spaceId, key.id, session)) })} />)}</Rows>)}
      <More title="How to use a key">
        <p className="n-grey">Send the key as <code>Authorization: Bearer …</code> to <code>{API_URL}/v1/public</code>.</p>
        <p className="n-grey"><code>GET /bots</code>, <code>POST /bots/BOT/messages</code> with <code>{'{"message":"Hello"}'}</code>, then <code>GET /bots/BOT/chats/CHAT/runs/RUN</code> until it has a reply, and <code>GET /usage</code>.</p>
      </More>
      {creating && <Dialog title="Create key" onClose={() => setCreating(false)}>
        <CreateForm bots={everyone} onCancel={() => setCreating(false)} onCreate={async (input) => { const made = await createApiKey(spaceId, session, input); setCreating(false); setShown(made); await keys.reload(); }} />
      </Dialog>}
      {shown && <Secret value={shown.plaintext} onClose={() => setShown(null)} />}
    </>
  );
}

function KeyRow({ item, bot, spaceId, session, onRotate, onRevoke }: { item: ApiKey; bot: string; spaceId: string; session: PanelProps["session"]; onRotate: () => void; onRevoke: () => void }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Row title={item.name} sub={`${item.key_prefix}… · ${bot} · ${item.used_today} requests today`}>
        <Menu label={`More for ${item.name}`} items={[
          { label: "Usage", onSelect: () => setOpen(true) },
          { label: "Replace the secret", onSelect: onRotate },
          { label: "Revoke", onSelect: onRevoke, bad: true },
        ]} />
      </Row>
      {open && <Dialog title={`Usage of ${item.name}`} onClose={() => setOpen(false)}><Usage spaceId={spaceId} session={session} item={item} /></Dialog>}
    </>
  );
}

function Usage({ spaceId, session, item }: { spaceId: string; session: PanelProps["session"]; item: ApiKey }) {
  const usage = useLoad(() => getApiKeyUsage(spaceId, item.id, session), [item.id]);
  if (!usage.data) return usage.error ? <Failed onRetry={() => void usage.reload()}>The usage did not load.</Failed> : <Loading />;
  return (
    <>
      <p className="n-grey">Limits: {item.per_minute_limit} a minute, {item.daily_request_limit} a day.</p>
      {usage.data.days.length ? <Rows>{usage.data.days.map((day) => <Row key={day.usage_date} title={day.usage_date} sub={`${day.request_count} requests · ${day.credits} credits`} />)}</Rows> : <Empty title="Not used yet" />}
    </>
  );
}

function CreateForm({ bots, onCreate, onCancel }: { bots: ReadonlyArray<{ id: string; name: string }>; onCreate: (input: Parameters<typeof createApiKey>[2]) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = React.useState("");
  const [bot, setBot] = React.useState("");
  const [scopes, setScopes] = React.useState<ApiKeyScope[]>(["bots:read", "messages:send", "messages:read"]);
  const [minute, setMinute] = React.useState("60");
  const [day, setDay] = React.useState("10000");
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState<string | null>(null);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true); setFailed(null);
    try { await onCreate({ name: name.trim(), scopes, bot_id: bot || null, per_minute_limit: Number(minute), daily_request_limit: Number(day) }); }
    catch (cause) { setFailed(plainError(cause)); setBusy(false); }
  };
  return (
    <form className="n-stack" onSubmit={(event) => void submit(event)}>
      <Field label="Name"><Input value={name} maxLength={120} required placeholder="My website" onChange={(event) => setName(event.target.value)} /></Field>
      <Field label="Which bot"><Select value={bot} onChange={(event) => setBot(event.target.value)}><option value="">All bots</option>{bots.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select></Field>
      {CAN.map(({ scope, label }) => <div key={scope} className="n-line"><Switch label={label} on={scopes.includes(scope)} onChange={(on) => setScopes(on ? [...scopes, scope] : scopes.filter((item) => item !== scope))} /><span>{label}</span></div>)}
      <Field label="Requests a minute"><Input type="number" min={1} max={600} required value={minute} onChange={(event) => setMinute(event.target.value)} /></Field>
      <Field label="Requests a day"><Input type="number" min={1} max={1000000} required value={day} onChange={(event) => setDay(event.target.value)} /></Field>
      <Note tone="warn">A message sent with this key runs the bot as you, on your credits.</Note>
      {failed && <Note tone="bad">{failed}</Note>}
      <div className="n-line"><Button type="submit" busy={busy} disabled={!name.trim() || !scopes.length}>Create key</Button><Button type="button" tone="line" onClick={onCancel}>Cancel</Button></div>
    </form>
  );
}

function Secret({ value, onClose }: { value: string; onClose: () => void }) {
  const { say } = useFeedback();
  return (
    <Dialog title="Copy your key now" onClose={onClose}>
      <div className="n-stack">
        <p>It is shown only this once.</p>
        <code style={{ overflowWrap: "anywhere" }} data-testid="api-key-secret">{value}</code>
        <div className="n-line"><Button onClick={() => void navigator.clipboard.writeText(value).then(() => say(t("t.copied")))}>Copy</Button><Button tone="line" onClick={onClose}>Done</Button></div>
      </div>
    </Dialog>
  );
}
