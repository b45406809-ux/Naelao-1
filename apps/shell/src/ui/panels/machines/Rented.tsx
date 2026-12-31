"use client";

import { t, dateLocale } from "@/lib/i18n/translator";
import { t as st } from "@/lib/i18n/screens/machines";
import * as React from "react";
import { apiFetch, type SessionCredentials } from "@/lib/api";
import { isProductPanelAuthUnavailable } from "@/lib/product-panel-auth";
import { Button, Dialog, Failed, Field, Input, Loading, Menu, Note, Pill, Row, Rows, Select, Switch, plainError, useFeedback, useLoad } from "../../kit";
import { useAct } from "../bots/parts";
import { counted, when, words } from "./machines";

interface Computer {
  id: string; scope: { spaceId?: string; projectId?: string; branch?: string }; state: string; templateId: string; templateVersion: string; providerPreference: string; ownership: string; filesystemMode: string; connectionId: string | null;
  activeOperationId?: string | null; activeOperationType?: string | null; activeOperationStatus?: string | null; agentportLinkStatus?: string | null; agentportCapabilities?: string[];
}
interface Account { id: string; provider: string; ownership: string; status: string; region: string | null; credentialCheckStatus?: string; credentialCheckErrorCode?: string | null; controlPlaneVerifiedAt?: string | null }
interface Spent { usage: { from: string; to: string; totalMicros: number; byIntegration: Array<{ kind: string; costMicros: number; awakeMinutes?: number }> }; notice: string }
interface Credits { credits: number; eventCount: number; days: number; note: string }

const MAY = [["agent37.computer.start", "machines.mayStart", "machines.mayStartNote"], ["agent37.computer.sleep", "machines.maySleep", ""], ["agent37.exec", "machines.mayExec", ""], ["agent37.artifacts.read", "machines.mayRead", ""], ["agent37.artifacts.write", "machines.mayWrite", ""]] as const;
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
  if (data === "off") return <span className="n-grey">{st("machines.rentedOff")}</span>;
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
          <Row key={computer.id} title={yours ? st("machines.yourAgentComputer") : st("machines.rentedComputer")} sub={[`${words(computer.templateId)} ${computer.templateVersion}`, words(computer.providerPreference), words(computer.filesystemMode), yours ? shared ? st("machines.botMayDo", { list: MAY.filter(([id]) => computer.agentportCapabilities?.includes(id)).map(([, label]) => st(label).toLowerCase()).join(", ") }) : st("machines.notSharedBot") : ""].filter(Boolean).join(". ")}>
            <Pill>{words(computer.state)}</Pill>
            {lost && <Button size="small" tone="line" onClick={() => ask(st("machines.checkHappenedTitle"), computer.activeOperationType === "start" ? st("machines.checkStart") : st("machines.checkSleep"), st("machines.check"), async () => {
              const result = await send<{ operation?: { status?: string; observedState?: string } }>(`${at(computer)}/operations/${encodeURIComponent(lost)}/reconcile`, { confirm: true });
              if (result.operation?.status !== "complete") throw new Error(st("machines.agentSays", { state: words(result.operation?.observedState ?? st("machines.notKnownState")) }));
            }, st("machines.checked"))}>{st("machines.checkIt")}</Button>}
            <Menu label={st("machines.computerOptions")} items={[
              yours && !shared && { label: st("machines.shareWithBot"), icon: "link", onSelect: () => setSharing(computer) },
              yours && shared && { label: st("machines.stopSharing"), icon: "close", onSelect: () => ask(st("machines.stopSharingTitle"), st("machines.stopSharingText"), st("machines.stopSharing"), () => send(`${at(computer)}/agentport-revoke`, undefined, "agent37-unshare"), st("machines.noLongerShared"), true) },
              { label: st("machines.remove"), icon: "trash", bad: true, onSelect: () => ask(st("machines.removeComputerTitle"), st("machines.removeComputerText"), st("machines.remove"), () => send(at(computer), undefined, undefined, "DELETE"), st("machines.removed"), true) },
            ]} />
          </Row>);
      })}</Rows> : <span className="n-grey">{st("machines.noRentedComputer")}</span>}
      <span className="n-line"><Button tone="line" size="small" icon="plus" onClick={() => setAdding(true)}>{st("machines.addComputer")}</Button><Button size="small" busy={busy === "credits"} onClick={() => void act("credits", async () => setCredits(await get<Credits>(`/v1/usage?${new URLSearchParams({ days: "30", spaceId, projectId: botId })}`)))}>{st("machines.whatCost")}</Button></span>
      {credits && <Note>{st("machines.costLine", { credits: counted("machines.creditCount", credits.credits), days: counted("machines.dayCount", credits.days), uses: counted("machines.useCount", credits.eventCount), note: credits.note })}</Note>}
      <Rows label={st("machines.yourAgentAccount")}>
        {data.accounts.map((account) => { const gone = account.status === "revoked", money = spent[account.id]; return (
          <Row key={account.id} title={`Agent37${account.region ? `, ${account.region}` : ""}`} sub={money ? st("machines.spentLine", { amount: dollars(money.usage.totalMicros), from: money.usage.from, to: money.usage.to, items: money.usage.byIntegration.map((item) => `${words(item.kind)} ${dollars(item.costMicros)}`).join(", "), notice: money.notice }) : gone ? st("machines.disconnected") : account.credentialCheckStatus === "verified" ? account.controlPlaneVerifiedAt ? st("machines.keyWorksChecked", { time: when(account.controlPlaneVerifiedAt) }) : st("machines.keyWorks") : account.credentialCheckErrorCode ? st("machines.keyRefused") : st("machines.keyUnchecked")}>
            {!gone && <>
              {account.credentialCheckStatus !== "verified" ? <Button size="small" tone="line" busy={busy === account.id} onClick={() => void run(account.id, () => send(`/v1/connections/${encodeURIComponent(account.id)}/verify`), st("machines.keyWorks"))}>{st("machines.checkKey")}</Button>
                : <Button size="small" busy={busy === account.id} onClick={() => void act(account.id, async () => { const result = await get<Spent>(`/v1/connections/${encodeURIComponent(account.id)}/usage?from=${day(Date.now() - 29 * 86_400_000)}&to=${day(Date.now())}`); setSpent((now) => ({ ...now, [account.id]: result })); })}>{st("machines.whatCost")}</Button>}
              <Button size="small" tone="line" onClick={() => ask(st("machines.disconnectAgentTitle"), st("machines.disconnectAgentText"), st("machines.disconnect"), () => send(`/v1/connections/${encodeURIComponent(account.id)}`, undefined, undefined, "DELETE"), st("machines.disconnected"), true)}>{st("machines.disconnect")}</Button></>}
          </Row>); })}
        <Row title={data.accounts.length ? st("machines.connectAnother") : st("machines.connectYours")} sub={st("machines.billsDirect")}><Button size="small" tone="line" onClick={() => setConnecting(true)}>{st("machines.connect")}</Button></Row>
      </Rows>
      {data.providers.length > 0 && <span className="n-small n-grey">{st("machines.availableNow", { list: data.providers.map((item) => `${words(item.id)} (${words(item.status).toLowerCase()})`).join(", ") })}</span>}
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
    <Dialog title={st("machines.connectAgent")} onClose={onClose}>
      <form className="n-stack" onSubmit={submit}>
        <p className="n-lead">{st("machines.billsForUse")}</p>
        <Field label={st("machines.apiKey")}><Input type="password" autoComplete="off" value={apiKey} onChange={(event) => setApiKey(event.target.value)} /></Field>
        <Field label={st("machines.instanceKey")}><Input type="password" autoComplete="off" value={instanceKey} onChange={(event) => setInstanceKey(event.target.value)} /></Field>
        <Field label={st("machines.region")} hint={st("machines.regionHint")}><Input autoComplete="off" maxLength={80} value={region} onChange={(event) => setRegion(event.target.value)} /></Field>
        {error && <Note tone="bad">{error}</Note>}
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>{st("machines.notNow")}</Button><Button size="big" tone="dark" type="submit" busy={busy} disabled={!apiKey.trim() || !instanceKey.trim()}>{st("machines.connect")}</Button></div>
      </form>
    </Dialog>
  );
}

function Add({ accounts, onClose, onAdd }: { accounts: Account[]; onClose: () => void; onAdd: (account: string) => Promise<void> }) {
  const [account, setAccount] = React.useState("");
  const { busy, error, submit } = useSubmit(() => onAdd(account));
  return (
    <Dialog title={st("machines.addForBotTitle")} onClose={onClose}>
      <form className="n-stack" onSubmit={submit}>
        <p className="n-lead">{st("machines.savesSettings")}</p>
        <Field label={st("machines.where")}><Select value={account} onChange={(event) => setAccount(event.target.value)}><option value="">{st("machines.letChoose")}</option>{accounts.map((item) => <option key={item.id} value={item.id}>{item.credentialCheckStatus === "verified" ? `${st("machines.myAgentAccount")}${item.region ? `, ${item.region}` : ""}` : st("machines.keyNotChecked", { name: `${st("machines.myAgentAccount")}${item.region ? `, ${item.region}` : ""}` })}</option>)}</Select></Field>
        {error && <Note tone="bad">{error}</Note>}
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>{st("machines.notNow")}</Button><Button size="big" tone="dark" type="submit" busy={busy}>{st("machines.add")}</Button></div>
      </form>
    </Dialog>
  );
}

function Share({ computer, onClose, onShare }: { computer: Computer; onClose: () => void; onShare: (may: string[]) => Promise<void> }) {
  const [may, setMay] = React.useState<string[]>(computer.agentportCapabilities ?? []);
  const { busy, error, submit } = useSubmit(() => onShare(may));
  return (
    <Dialog title={st("machines.whatMayBot")} onClose={onClose}>
      <form className="n-stack" onSubmit={submit}>
        <Rows>{MAY.map(([id, label, note]) => <Row key={id} title={st(label)} sub={note ? st(note) : ""}><Switch label={st(label)} on={may.includes(id)} onChange={(on) => setMay((now) => on ? [...now, id] : now.filter((item) => item !== id))} /></Row>)}</Rows>
        <span className="n-small n-grey">{st("machines.neverSeesKeys")}</span>
        {error && <Note tone="bad">{error}</Note>}
        <div className="n-dialog-end"><Button size="big" onClick={onClose}>{st("machines.notNow")}</Button><Button size="big" tone="dark" type="submit" busy={busy} disabled={may.length === 0}>{st("machines.share")}</Button></div>
      </form>
    </Dialog>
  );
}
