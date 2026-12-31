"use client";

import { t, dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import { apiFetch, type SessionCredentials } from "@/lib/api";
import { isProductPanelAuthUnavailable } from "@/lib/product-panel-auth";
import { Button, Dialog, Failed, Field, Input, Loading, Menu, Note, Pill, Row, Rows, Select, Switch, plainError, useFeedback, useLoad } from "../../kit";
import { useAct } from "../bots/parts";
import { plural, when, words } from "./machines";

interface Computer {
  id: string; scope: { spaceId?: string; projectId?: string; branch?: string }; state: string; templateId: string; templateVersion: string; providerPreference: string; ownership: string; filesystemMode: string; connectionId: string | null;
  activeOperationId?: string | null; activeOperationType?: string | null; activeOperationStatus?: string | null; agentportLinkStatus?: string | null; agentportCapabilities?: string[];
}
interface Account { id: string; provider: string; ownership: string; status: string; region: string | null; credentialCheckStatus?: string; credentialCheckErrorCode?: string | null; controlPlaneVerifiedAt?: string | null }
interface Spent { usage: { from: string; to: string; totalMicros: number; byIntegration: Array<{ kind: string; costMicros: number; awakeMinutes?: number }> }; notice: string }
interface Credits { credits: number; eventCount: number; days: number; note: string }

const MAY = [["agent37.computer.start", "Start the computer", "Agent37 may charge you for this"], ["agent37.computer.sleep", "Put it to sleep", ""], ["agent37.exec", "Run commands", ""], ["agent37.artifacts.read", "Read files you pick there", ""], ["agent37.artifacts.write", "Copy files you pick to it", ""]] as const;
const dollars = (micros: number) => new Intl.NumberFormat(dateLocale(), { style: "currency", currency: "USD" }).format(micros / 1_000_000);
const day = (at: number) => new Date(at).toISOString().slice(0, 10);

/** Computers rented for one bot, from Naelao's choice or the person's own Agent37 account. */
export function Rented({ spaceId, botId, session }: { spaceId: string; botId: string; session: SessionCredentials }) {
  const { say, confirm } = useFeedback();
  const { busy, error: failed, act } = useAct();
  const [connecting, setConnecting] = React.useState(false);
  const [adding, setAdding] = React.useState(false);
  const [sharing, setSharing] = React.useState<Computer | null>(null);
  const [spent, setSpent] = React.useState<Record<string, Spent>>({});
  const [credits, setCredits] = React.useState<Credits | null>(null);
  const get = <T,>(path: string) => apiFetch<T>(path, { session, cache: "no-store" });
  const send = <T,>(path: string, body?: unknown, key?: string, method = "POST") => apiFetch<T>(path, { method, session, ...(key ? { headers: { "idempotency-key": `${key}-${crypto.randomUUID()}` } } : {}), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const { data, error, reload } = useLoad(async () => {
    try {
      const [computers, providers, accounts] = await Promise.all([get<{ computers: Computer[] }>("/v1/computers"), get<{ providers: Array<{ id: string; status: string; reason: string }> }>("/v1/providers"), get<{ connections: Account[] }>("/v1/connections")]);
      return { computers: computers.computers.filter((item) => item.scope.spaceId === spaceId && item.scope.projectId === botId), providers: providers.providers, accounts: accounts.connections.filter((item) => item.provider === "agent37") };
    } catch (cause) { if (isProductPanelAuthUnavailable(cause)) return "off" as const; throw cause; }
  }, [spaceId, botId, session]);
  if (!data) return error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Loading rows={2} />;
  if (data === "off") return <span className="n-grey">Rented computers are not available for this account yet.</span>;
  const run = async (key: string, work: () => Promise<unknown>, done: string) => { await act(key, work, done); await reload(); };
  // A dialog shows its own error, so the work must fail there.
  const ask = (title: string, text: string, yes: string, work: () => Promise<unknown>, done: string, red = false) => confirm({ title, text, yes, red, run: async () => { await work(); await reload(); say(done); } });
  const at = (computer: Computer) => `/v1/computers/${encodeURIComponent(computer.id)}`;

  return (
    <div className="n-stack">
      {data.computers.length > 0 ? <Rows>{data.computers.map((computer) => {
        const yours = computer.providerPreference === "agent37" && computer.ownership === "customer_owned", shared = computer.agentportLinkStatus === "active";
        const lost = computer.state === "recovery_required" && computer.activeOperationStatus === "indeterminate" && ["start", "sleep"].includes(computer.activeOperationType ?? "") ? computer.activeOperationId : null;
        return (
          <Row key={computer.id} title={yours ? "Your Agent37 computer" : "Rented computer"} sub={[`${words(computer.templateId)} ${computer.templateVersion}`, words(computer.providerPreference), words(computer.filesystemMode), yours ? shared ? `the bot may: ${MAY.filter(([id]) => computer.agentportCapabilities?.includes(id)).map(([, label]) => label.toLowerCase()).join(", ")}` : "not shared with the bot" : ""].filter(Boolean).join(". ")}>
            <Pill>{words(computer.state)}</Pill>
            {lost && <Button size="small" tone="line" onClick={() => ask("Check what happened?", `Agent37 did not say if the last ${computer.activeOperationType} worked. This only looks, it does not do it again.`, "Check", async () => {
              const result = await send<{ operation?: { status?: string; observedState?: string } }>(`${at(computer)}/operations/${encodeURIComponent(lost)}/reconcile`, { confirm: true });
              if (result.operation?.status !== "complete") throw new Error(`Agent37 says: ${words(result.operation?.observedState ?? "not known")}. Check again later.`);
            }, "Checked")}>Check it</Button>}
            <Menu label="Computer options" items={[
              yours && !shared && { label: "Share with the bot", icon: "link", onSelect: () => setSharing(computer) },
              yours && shared && { label: "Stop sharing", icon: "close", onSelect: () => ask("Stop sharing this computer?", "The bot can no longer use it. Your Agent37 account stays connected.", "Stop sharing", () => send(`${at(computer)}/agentport-revoke`, undefined, "agent37-unshare"), "No longer shared", true) },
              { label: "Remove", icon: "trash", bad: true, onSelect: () => ask("Remove this computer?", "The bot can no longer use it, and its settings here are gone.", "Remove", () => send(at(computer), undefined, undefined, "DELETE"), "Removed", true) },
            ]} />
          </Row>);
      })}</Rows> : <span className="n-grey">No rented computer for this bot.</span>}
      <span className="n-line"><Button tone="line" size="small" icon="plus" onClick={() => setAdding(true)}>Add a computer</Button><Button size="small" busy={busy === "credits"} onClick={() => void act("credits", async () => setCredits(await get<Credits>(`/v1/usage?${new URLSearchParams({ days: "30", spaceId, projectId: botId })}`)))}>What did it cost?</Button></span>
      {credits && <Note>{plural(credits.credits, "credit")} in {credits.days} days, from {plural(credits.eventCount, "use")}. {credits.note}</Note>}
      <Rows label="Your Agent37 account">
        {data.accounts.map((account) => { const gone = account.status === "revoked", money = spent[account.id]; return (
          <Row key={account.id} title={`Agent37${account.region ? `, ${account.region}` : ""}`} sub={money ? `${dollars(money.usage.totalMicros)} from ${money.usage.from} to ${money.usage.to}. ${money.usage.byIntegration.map((item) => `${words(item.kind)} ${dollars(item.costMicros)}`).join(", ")}. ${money.notice}` : gone ? "Disconnected" : account.credentialCheckStatus === "verified" ? `The key works${account.controlPlaneVerifiedAt ? `, checked ${when(account.controlPlaneVerifiedAt)}` : ""}` : account.credentialCheckErrorCode ? "The key was refused. Connect again with a new one" : "The key is not checked yet"}>
            {!gone && <>
              {account.credentialCheckStatus !== "verified" ? <Button size="small" tone="line" busy={busy === account.id} onClick={() => void run(account.id, () => send(`/v1/connections/${encodeURIComponent(account.id)}/verify`), "The key works")}>Check key</Button>
                : <Button size="small" busy={busy === account.id} onClick={() => void act(account.id, async () => { const result = await get<Spent>(`/v1/connections/${encodeURIComponent(account.id)}/usage?from=${day(Date.now() - 29 * 86_400_000)}&to=${day(Date.now())}`); setSpent((now) => ({ ...now, [account.id]: result })); })}>What did it cost?</Button>}
              <Button size="small" tone="line" onClick={() => ask("Disconnect Agent37?", "Bots stop using computers from this account. Cleaning up there can take a while.", "Disconnect", () => send(`/v1/connections/${encodeURIComponent(account.id)}`, undefined, undefined, "DELETE"), "Disconnected", true)}>Disconnect</Button></>}
          </Row>); })}
        <Row title={data.accounts.length ? "Connect another account" : "Connect your account"} sub="Agent37 bills you directly"><Button size="small" tone="line" onClick={() => setConnecting(true)}>Connect</Button></Row>
      </Rows>
      {data.providers.length > 0 && <span className="n-small n-grey">Available now: {data.providers.map((item) => `${words(item.id)} (${words(item.status).toLowerCase()})`).join(", ")}.</span>}
      {failed && <Note tone="bad">{failed}</Note>}
      {connecting && <Connect onClose={() => setConnecting(false)} onSave={async (credentials, region, key) => { await apiFetch("/v1/connections", { method: "POST", session, headers: { "idempotency-key": key }, body: JSON.stringify({ provider: "agent37", credentials, ...(region ? { region } : {}) }) }); setConnecting(false); await reload(); say(t("t.connectedCheck")); }} />}
      {adding && <Add accounts={data.accounts.filter((item) => item.ownership === "customer_owned" && item.status !== "revoked")} onClose={() => setAdding(false)} onAdd={async (account) => {
        await send("/v1/computers", { scope: { spaceId, projectId: botId, branch: "main" }, templateId: "node", templateVersion: "1", provider: account ? "agent37" : "auto", ...(account ? { connectionId: account } : {}), resources: { cpu: 2, memoryMiB: 4096, diskGiB: 4 }, filesystemId: `fs_${crypto.randomUUID()}` }, "computer-create");
        setAdding(false); await reload(); say(t("t.addedNotRunning"));
      }} />}
      {sharing && <Share computer={sharing} onClose={() => setSharing(null)} onShare={async (capabilities) => { await send(`${at(sharing)}/agentport-share`, { capabilities }, "agent37-share"); setSharing(null); await reload(); say(t("t.sharedWithBot")); }} />}
    </div>
  );
}

function useSubmit(work: () => Promise<void>) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  return { busy, error, submit: (event: React.FormEvent) => { event.preventDefault(); setBusy(true); setError(""); work().catch((cause: unknown) => { setError(plainError(cause)); setBusy(false); }); } };
}

function Connect({ onClose, onSave }: { onClose: () => void; onSave: (credentials: { apiKey: string; instanceKey: string }, region: string, key: string) => Promise<void> }) {
  const [apiKey, setApiKey] = React.useState("");
  const [instanceKey, setInstanceKey] = React.useState("");
  const [region, setRegion] = React.useState("");
  // The same details sent twice connect once; other details are a new request.
  const key = React.useMemo(() => `agent37-connect-${crypto.randomUUID()}`, [apiKey, instanceKey, region]); // eslint-disable-line react-hooks/exhaustive-deps
  const { busy, error, submit } = useSubmit(() => onSave({ apiKey: apiKey.trim(), instanceKey: instanceKey.trim() }, region.trim(), key));
  return (
    <Dialog title="Connect Agent37" onClose={onClose}>
      <form className="n-stack" onSubmit={submit}>
        <p className="n-lead">Agent37 bills you directly for what bots use there.</p>
        <Field label="API key"><Input type="password" autoComplete="off" value={apiKey} onChange={(event) => setApiKey(event.target.value)} /></Field>
        <Field label="Instance key"><Input type="password" autoComplete="off" value={instanceKey} onChange={(event) => setInstanceKey(event.target.value)} /></Field>
        <Field label="Region" hint="Leave empty if you are not sure"><Input autoComplete="off" maxLength={80} value={region} onChange={(event) => setRegion(event.target.value)} /></Field>
        {error && <Note tone="bad">{error}</Note>}
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>Not now</Button><Button size="big" tone="dark" type="submit" busy={busy} disabled={!apiKey.trim() || !instanceKey.trim()}>Connect</Button></div>
      </form>
    </Dialog>
  );
}

function Add({ accounts, onClose, onAdd }: { accounts: Account[]; onClose: () => void; onAdd: (account: string) => Promise<void> }) {
  const [account, setAccount] = React.useState("");
  const { busy, error, submit } = useSubmit(() => onAdd(account));
  return (
    <Dialog title="Add a computer for this bot?" onClose={onClose}>
      <form className="n-stack" onSubmit={submit}>
        <p className="n-lead">This saves the settings. Nothing starts and nothing is charged now.</p>
        <Field label="Where"><Select value={account} onChange={(event) => setAccount(event.target.value)}><option value="">Let Naelao choose</option>{accounts.map((item) => <option key={item.id} value={item.id}>My Agent37 account{item.region ? `, ${item.region}` : ""}{item.credentialCheckStatus === "verified" ? "" : " (key not checked)"}</option>)}</Select></Field>
        {error && <Note tone="bad">{error}</Note>}
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>Not now</Button><Button size="big" tone="dark" type="submit" busy={busy}>Add</Button></div>
      </form>
    </Dialog>
  );
}

function Share({ computer, onClose, onShare }: { computer: Computer; onClose: () => void; onShare: (may: string[]) => Promise<void> }) {
  const [may, setMay] = React.useState<string[]>(computer.agentportCapabilities ?? []);
  const { busy, error, submit } = useSubmit(() => onShare(may));
  return (
    <Dialog title="What may the bot do there?" onClose={onClose}>
      <form className="n-stack" onSubmit={submit}>
        <Rows>{MAY.map(([id, label, note]) => <Row key={id} title={label} sub={note}><Switch label={label} on={may.includes(id)} onChange={(on) => setMay((now) => on ? [...now, id] : now.filter((item) => item !== id))} /></Row>)}</Rows>
        <span className="n-small n-grey">The bot never sees your keys.</span>
        {error && <Note tone="bad">{error}</Note>}
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>Not now</Button><Button size="big" tone="dark" type="submit" busy={busy} disabled={may.length === 0}>Share</Button></div>
      </form>
    </Dialog>
  );
}
