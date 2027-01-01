"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { API_URL } from "@/lib/api/core";
import { createApiKey, getApiKeyUsage, listApiKeys, revokeApiKey, rotateApiKey, type ApiKey, type ApiKeyScope, type NewApiKey } from "@/lib/api/api-keys";
import { Button, Dialog, Empty, Failed, Field, Input, Loading, Menu, More, Note, PanelHead, Row, Rows, Select, Switch, plainError, useFeedback, useLoad } from "../kit";
import { useShell } from "../shell/ShellData";
import type { PanelProps } from "./registry";
import { t as st } from "@/lib/i18n/screens/panels-a";

const CAN = [
  { scope: "bots:read", label: "panelsA.keys.canBots" },
  { scope: "messages:send", label: "panelsA.keys.canSend" },
  { scope: "messages:read", label: "panelsA.keys.canRead" },
  { scope: "usage:read", label: "panelsA.keys.canUsage" },
] as const;

export default function ApiKeys({ spaceId, session, small }: PanelProps) {
  const { space, bots, spaceBot } = useShell();
  const owner = space?.role === "owner";
  const keys = useLoad(async () => owner ? listApiKeys(spaceId, session) : [], [spaceId, owner]);
  const [creating, setCreating] = React.useState(false);
  const [shown, setShown] = React.useState<NewApiKey | null>(null);
  const [failed, setFailed] = React.useState<string | null>(null);
  const { confirm } = useFeedback();
  const everyone = [...(spaceBot ? [spaceBot] : []), ...bots].filter((bot) => bot.status !== "archived");
  const botName = (id: string | null) => id === null ? st("panelsA.allBots") : everyone.find((bot) => bot.id === id)?.name ?? st("panelsA.keys.removedBot");
  const active = (keys.data ?? []).filter((key) => key.status === "active");

  if (!owner) return <><PanelHead title={st("panelsA.keys.title")} /><p className="n-grey">{st("panelsA.keys.ownerOnly")}</p></>;
  if (small) return <><PanelHead title={st("panelsA.keys.title")} /><p className="n-grey">{keys.data ? st("panelsA.keys.activeCount", { count: active.length }) : st("panelsA.loading")}</p></>;

  const act = async (work: () => Promise<unknown>) => {
    setFailed(null);
    try { await work(); await keys.reload(); } catch (cause) { setFailed(plainError(cause)); }
  };

  return (
    <>
      <PanelHead title={st("panelsA.keys.title")} lead={st("panelsA.keys.lead")}><Button onClick={() => setCreating(true)}>{st("panelsA.keys.create")}</Button></PanelHead>
      {failed && <Note tone="bad">{failed}</Note>}
      {keys.error ? <Failed onRetry={() => void keys.reload()}>{st("panelsA.keys.notLoaded")}</Failed> : !keys.data ? <Loading /> : !active.length ? <Empty title={st("panelsA.keys.none")} /> : (
        <Rows label={st("panelsA.keys.active")}>{active.map((key) => <KeyRow key={key.id} item={key} bot={botName(key.bot_id)} spaceId={spaceId} session={session}
          onRotate={() => confirm({ title: st("panelsA.keys.rotateTitle", { name: key.name }), text: st("panelsA.keys.rotateText"), yes: st("panelsA.keys.replace"), run: () => act(async () => setShown(await rotateApiKey(spaceId, key.id, session))) })}
          onRevoke={() => confirm({ title: st("panelsA.keys.revokeTitle", { name: key.name }), text: st("panelsA.keys.revokeText"), yes: st("panelsA.keys.revoke"), red: true, run: () => act(() => revokeApiKey(spaceId, key.id, session)) })} />)}</Rows>)}
      <More title={st("panelsA.keys.howTo")}>
        <p className="n-grey">{st("panelsA.keys.sendAs")} <code>Authorization: Bearer …</code> {st("panelsA.keys.to")} <code>{API_URL}/v1/public</code>.</p>
        <p className="n-grey"><code>GET /bots</code>, <code>POST /bots/BOT/messages</code> {st("panelsA.keys.with")} <code>{'{"message":"Hello"}'}</code>{st("panelsA.keys.then")} <code>GET /bots/BOT/chats/CHAT/runs/RUN</code> {st("panelsA.keys.untilReply")} <code>GET /usage</code>.</p>
      </More>
      {creating && <Dialog title={st("panelsA.keys.create")} onClose={() => setCreating(false)}>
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
      <Row title={item.name} sub={st("panelsA.keys.row", { prefix: item.key_prefix, bot, count: item.used_today })}>
        <Menu label={st("panelsA.moreFor", { name: item.name })} items={[
          { label: st("panelsA.keys.usage"), onSelect: () => setOpen(true) },
          { label: st("panelsA.keys.replaceSecret"), onSelect: onRotate },
          { label: st("panelsA.keys.revoke"), onSelect: onRevoke, bad: true },
        ]} />
      </Row>
      {open && <Dialog title={st("panelsA.keys.usageOf", { name: item.name })} onClose={() => setOpen(false)}><Usage spaceId={spaceId} session={session} item={item} /></Dialog>}
    </>
  );
}

function Usage({ spaceId, session, item }: { spaceId: string; session: PanelProps["session"]; item: ApiKey }) {
  const usage = useLoad(() => getApiKeyUsage(spaceId, item.id, session), [item.id]);
  if (!usage.data) return usage.error ? <Failed onRetry={() => void usage.reload()}>{st("panelsA.keys.usageNotLoaded")}</Failed> : <Loading />;
  return (
    <>
      <p className="n-grey">{st("panelsA.keys.limits", { minute: item.per_minute_limit, day: item.daily_request_limit })}</p>
      {usage.data.days.length ? <Rows>{usage.data.days.map((day) => <Row key={day.usage_date} title={day.usage_date} sub={st("panelsA.keys.dayLine", { requests: day.request_count, credits: day.credits })} />)}</Rows> : <Empty title={st("panelsA.keys.unused")} />}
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
      <Field label={st("panelsA.name")}><Input value={name} maxLength={120} required placeholder={st("panelsA.keys.myWebsite")} onChange={(event) => setName(event.target.value)} /></Field>
      <Field label={st("panelsA.keys.whichBot")}><Select value={bot} onChange={(event) => setBot(event.target.value)}><option value="">{st("panelsA.allBots")}</option>{bots.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select></Field>
      {CAN.map(({ scope, label }) => <div key={scope} className="n-line"><Switch label={st(label)} on={scopes.includes(scope)} onChange={(on) => setScopes(on ? [...scopes, scope] : scopes.filter((item) => item !== scope))} /><span>{st(label)}</span></div>)}
      <Field label={st("panelsA.keys.perMinute")}><Input type="number" min={1} max={600} required value={minute} onChange={(event) => setMinute(event.target.value)} /></Field>
      <Field label={st("panelsA.keys.perDay")}><Input type="number" min={1} max={1000000} required value={day} onChange={(event) => setDay(event.target.value)} /></Field>
      <Note tone="warn">{st("panelsA.keys.warn")}</Note>
      {failed && <Note tone="bad">{failed}</Note>}
      <div className="n-line"><Button type="submit" busy={busy} disabled={!name.trim() || !scopes.length}>{st("panelsA.keys.create")}</Button><Button type="button" tone="line" onClick={onCancel}>{st("panelsA.cancel")}</Button></div>
    </form>
  );
}

function Secret({ value, onClose }: { value: string; onClose: () => void }) {
  const { say } = useFeedback();
  return (
    <Dialog title={st("panelsA.keys.copyNow")} onClose={onClose}>
      <div className="n-stack">
        <p>{st("panelsA.keys.once")}</p>
        <code style={{ overflowWrap: "anywhere" }} data-testid="api-key-secret">{value}</code>
        <div className="n-line"><Button onClick={() => void navigator.clipboard.writeText(value).then(() => say(t("t.copied")))}>{st("panelsA.copy")}</Button><Button tone="line" onClick={onClose}>{st("panelsA.done")}</Button></div>
      </div>
    </Dialog>
  );
}
