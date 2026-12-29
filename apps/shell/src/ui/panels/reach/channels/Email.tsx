"use client";

import * as React from "react";
import type { AssistantEmailProvisioning } from "@naelao/agent-sdk";
import type { AssistantChannelSettings, AssistantMailbox, ManagedServiceDashboard } from "@/lib/api";
import { Button, Failed, Field, Input, Loading, Menu, More, Note, Row, Rows, Segment, Select, Switch, TextArea, useFeedback, useLoad } from "../../../kit";
import { CopyText, credits, moment, Problem, useAct, useCall, words, type Where } from "../common";

type Autonomy = NonNullable<AssistantMailbox["autonomy"]>;
export function Email({ mailbox, settings, canManage, saveSettings, onChange, ...where }: Where & { mailbox: AssistantMailbox; settings: AssistantChannelSettings; canManage: boolean; saveSettings: (body: { emailProvisioning: AssistantEmailProvisioning }) => Promise<void>; onChange: () => Promise<void> }) {
  const call = useCall(where);
  const { busy, error, act } = useAct();
  const [marker, setMarker] = React.useState<{ subject_marker: string; expires_at: string } | null>(null);
  const rule = mailbox.autonomy;
  const [people, setPeople] = React.useState("");
  const [limit, setLimit] = React.useState("");
  React.useEffect(() => { setPeople((rule?.recipients ?? []).join("\n")); setLimit(String(rule?.dailySendLimit ?? "")); }, [rule]);
  const policy = (next: Partial<Autonomy>, done: string) => rule && act("policy", async () => { await call("set-policy", { policy: { ...rule, ...next } }, true); await onChange(); }, done);
  const list = people.split(/[\s,]+/).filter(Boolean);
  const address = mailbox.identity?.email_address;
  const setup = settings.emailProvisioningOverride ?? settings.emailProvisioning ?? { provider: "agentmail" as const, defaultMode: "none" as const, provisionOnCreate: false };
  return (
    <div className="n-stack">
      {address ? <CopyText text={address} label="Copy the email address" /> : <Note>This Space has no email address yet. It appears here when setup is done.</Note>}
      {rule && <Rows>
        <Row title="Ask before every email" sub={rule.mode === "approve" ? "Drafts wait in the inbox for you" : "It writes on its own to the people below"}><Switch on={rule.mode === "approve"} disabled={busy !== null} label="Ask before every email" onChange={(on) => void policy({ mode: on ? "approve" : "standing" }, on ? "It asks first" : "It may write to the people on the list")} /></Row>
        <Row title="Your own email" sub="So it knows it's you who writes"><Button tone="line" busy={busy === "pair"} onClick={() => void act("pair", () => call("register-owner-contact", {}, true), "Your email is linked")}>Link</Button></Row>
      </Rows>}
      {rule && <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void policy({ recipients: list, dailySendLimit: Math.min(1000, Math.max(1, Math.round(Number(limit)) || rule.dailySendLimit)) }, "Saved"); }}>
        {rule.mode === "standing" && <Field label="People it may write to without asking" hint="One email address per line"><TextArea rows={3} value={people} onChange={(event) => setPeople(event.target.value)} /></Field>}
        <Field label="Most emails a day" hint="Nothing goes out after that"><Input type="number" min={1} max={1000} value={limit} onChange={(event) => setLimit(event.target.value)} style={{ maxWidth: 140 }} /></Field>
        {(list.join() !== rule.recipients.join() || Number(limit) !== rule.dailySendLimit) && <Button tone="dark" type="submit" busy={busy === "policy"} style={{ alignSelf: "flex-start" }}>Save</Button>}
      </form>}
      <Problem>{error}</Problem>
      <More title="Give it work by email">
        <p className="n-grey">Get a mark, put it in the subject of your next email to this address, and it knows the work comes from you. Each mark works once.</p>
        {marker ? <><CopyText text={marker.subject_marker} label="Copy the mark" /><p className="n-small n-grey">Works until {moment(marker.expires_at)}.</p></> : <Button tone="line" busy={busy === "mark"} style={{ alignSelf: "flex-start" }} onClick={() => void act("mark", async () => setMarker(await call("command-token", {}, true)))}>Get a mark</Button>}
      </More>
      <More title="Another inbox">
        {canManage && <Field label="Inbox for this bot"><Select disabled={busy !== null} value={setup.defaultMode} onChange={(event) => void act("setup", () => saveSettings({ emailProvisioning: { provider: "agentmail", defaultMode: event.target.value as AssistantEmailProvisioning["defaultMode"], provisionOnCreate: false } }), "Saved")}><option value="none">Only the address above</option><option value="naelao_managed">One that Naelao runs, with a price first</option><option value="user_connected">My own AgentMail inbox</option></Select></Field>}
        <AgentMail {...where} />
      </More>
    </div>
  );
}

interface Quote { quoteId: string; credits: number; renewalCredits: number | null; maxCreditsPerPeriod: number; autoRenewAvailable: boolean; expiresAt: string }
type Account = ManagedServiceDashboard["accounts"][number];
/** Inboxes at AgentMail: one's own by key, or one Naelao runs for credits. */
function AgentMail({ spaceId, session, projectId }: Where) {
  const call = useCall({ spaceId, session });
  const { confirm, say } = useFeedback();
  const { data, error, reload } = useLoad(() => call<ManagedServiceDashboard>("managed-service-dashboard"), [call]);
  const { busy, error: problem, act } = useAct();
  const [own, setOwn] = React.useState<{ inbox: string; key: string; region: "us" | "eu" }>({ inbox: "", key: "", region: "us" });
  const [name, setName] = React.useState("");
  const [quote, setQuote] = React.useState<Quote | null>(null);
  const [open, setOpen] = React.useState<string | null>(null);
  // Members may still connect an inbox of their own; only owners and admins see the overview.
  const accounts = (data?.accounts ?? []).filter((account) => account.provider === "agentmail" && (!projectId || !account.projectId || account.projectId === projectId));
  const service = data?.capabilities.find((item) => item.provider === "agentmail" && item.serviceId === "agentmail");
  const sells = service?.state === "verified" && service.accountModes.includes("naelao_managed") && service.providerConfiguration.ready && service.entitlements.some((item) => item.operation === "provision" && item.eligibleForConfiguredRegion && item.creditsPerOperation);
  const at = (account: Account) => ({ connection_id: account.id, ...(account.projectId ? { projectId: account.projectId } : {}) });
  if (!data && !error) return <Loading rows={1} />;
  return (
    <>
      {accounts.length > 0 && <Rows>{accounts.map((account) => (
        <React.Fragment key={account.id}>
          <Row title={account.connectionMode === "naelao_managed" ? "Inbox run by Naelao" : "Your AgentMail inbox"} sub={`${words(account.status)}${account.region ? `, ${account.region.toUpperCase()}` : ""}`} onOpen={account.status === "active" ? () => setOpen(open === account.id ? null : account.id) : undefined}>
            {account.status === "active" && <Menu label="More for this inbox" items={[
              { label: "Refresh the AgentPort link", icon: "refresh", onSelect: () => void act("sync", () => call("agentmail-agentport-sync", { ...at(account), request_id: crypto.randomUUID().replaceAll("-", "") }, true), "Link refreshed") },
              { label: "See how full it is", icon: "gauge", onSelect: () => void act("usage", async () => { const { usage } = await call<{ usage: { messageCount: number; storageBytes: number } }>("agentmail-usage", at(account), true); say(`${usage.messageCount.toLocaleString()} messages, ${(usage.storageBytes / 1_048_576).toFixed(1)} MB`); }) },
              account.connectionMode === "naelao_managed" && { label: "Stop renewing", icon: "close" as const, bad: true, onSelect: () => confirm({ title: "Stop renewing this inbox?", text: "It keeps working until the paid period ends. Then the address stops.", yes: "Stop renewing", red: true, run: async () => { await call("agentmail-stop-renewal", at(account), true); await reload(); say("It won't renew"); } }) },
              account.connectionMode === "user_connected" && Boolean(account.ownerLinkId) && { label: "Disconnect", icon: "trash" as const, bad: true, onSelect: () => confirm({ title: "Disconnect AgentMail?", text: "This removes every AgentMail inbox you connected, in all your Spaces, and deletes the saved keys.", yes: "Disconnect", red: true, run: async () => { await call("agentport-owner-unlink", { ...at(account), owner_link_id: account.ownerLinkId }, true); await reload(); say("AgentMail is disconnected"); } }) },
            ]} />}
          </Row>
          {open === account.id && <MailRoutes account={account} where={{ spaceId, session, projectId: account.projectId ?? undefined }} onChange={reload} />}
        </React.Fragment>
      ))}</Rows>}
      <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void act("own", async () => { await call("agentmail-connect", { inbox_id: own.inbox.trim(), api_key: own.key, region: own.region }, true); setOwn({ ...own, inbox: "", key: "" }); await reload(); }, "Your inbox is connected"); }}>
        <strong>Use your own AgentMail inbox</strong>
        <Segment label="Where it is kept" value={own.region} onChange={(region) => setOwn({ ...own, region })} options={[{ value: "us", label: "United States" }, { value: "eu", label: "Europe" }]} />
        <Field label="Inbox ID"><Input autoComplete="off" value={own.inbox} onChange={(event) => setOwn({ ...own, inbox: event.target.value })} /></Field>
        <Field label="AgentMail key"><Input type="password" autoComplete="off" value={own.key} onChange={(event) => setOwn({ ...own, key: event.target.value })} /></Field>
        <Button tone="line" type="submit" busy={busy === "own"} disabled={!own.inbox.trim() || own.key.length < 16} style={{ alignSelf: "flex-start" }}>Connect</Button>
      </form>
      {sells && <form className="n-stack" onSubmit={(event) => { event.preventDefault(); void act("quote", async () => setQuote(await call("agentmail-quote", { display_name: name.trim() }, true))); }}>
        <strong>Or get one that Naelao runs</strong>
        <Field label="Name people see"><Input maxLength={120} value={name} onChange={(event) => { setName(event.target.value); setQuote(null); }} /></Field>
        {!quote ? <Button tone="line" type="submit" busy={busy === "quote"} disabled={!name.trim()} style={{ alignSelf: "flex-start" }}>See the price</Button>
          : <Note><span className="n-line">{credits(quote.credits)} now{quote.autoRenewAvailable && quote.renewalCredits !== null ? `, then ${credits(quote.renewalCredits)} a month` : ". It does not renew by itself"}.<Button tone="dark" size="small" onClick={() => confirm({ title: `Get this inbox for ${credits(quote.credits)}?`, text: quote.autoRenewAvailable && quote.renewalCredits !== null ? `It renews each month for ${credits(quote.renewalCredits)}, never more than ${credits(quote.maxCreditsPerPeriod)} in 30 days.` : "It stops at the end of the paid period.", yes: "Get it", run: async () => { if (Date.parse(quote.expiresAt) <= Date.now()) { setQuote(null); throw new Error("This price has run out. Ask for a new one."); } await call("agentmail-provision", { display_name: name.trim(), quote_id: quote.quoteId }, true); setQuote(null); await reload(); say("Your inbox is being made"); } })}>Get it</Button></span></Note>}
      </form>}
      <Problem>{problem}</Problem>
    </>
  );
}

interface Thread { threadKey: string; lastActivityAt: string | null; assistantId: string | null; wakeEnabled: boolean | null; routeRevision: number | null }
/** Which worker a new message wakes, for the whole inbox or for one conversation. */
function MailRoutes({ account, where, onChange }: { account: Account; where: Where; onChange: () => Promise<void> }) {
  const call = useCall(where);
  const { busy, error, act } = useAct();
  const [id, setId] = React.useState(account.assistantId ?? "");
  const [threads, setThreads] = React.useState<Thread[] | null>(null);
  const load = async () => setThreads((await call<{ threads: Thread[] }>("agentport-thread-routes-list", { connection_id: account.id }, true)).threads);
  const save = (wake: boolean) => act("route", async () => { await call("agentport-event-route-set", { connection_id: account.id, assistant_id: id.trim(), wake_enabled: wake }, true); await onChange(); }, "Saved");
  const route = (thread: Thread, assistant: string | null, wake: boolean) => act(thread.threadKey, async () => { await call("agentport-thread-route-set", { connection_id: account.id, thread_key: thread.threadKey, assistant_id: assistant, wake_enabled: wake }, true); await load(); }, "Saved");
  return (
    <div className="n-stack" style={{ padding: "4px 0 14px" }}>
      <Field label="Worker that reads new mail" hint="Its ID in AgentPort"><Input value={id} onChange={(event) => setId(event.target.value)} /></Field>
      <div className="n-line"><Switch on={account.wakeEnabled} disabled={busy !== null || !id.trim()} label="Wake it when mail arrives" onChange={(on) => void save(on)} /><span>Wake it when mail arrives</span>{id.trim() !== (account.assistantId ?? "") && <Button size="small" tone="line" disabled={!id.trim()} busy={busy === "route"} onClick={() => void save(account.wakeEnabled)}>Save</Button>}</div>
      {!threads ? <Button size="small" tone="line" busy={busy === "threads"} style={{ alignSelf: "flex-start" }} onClick={() => void act("threads", load)}>Choose for one conversation</Button>
        : threads.length === 0 ? <p className="n-small n-grey">No conversations yet.</p>
          : <Rows>{threads.map((thread) => <Row key={thread.threadKey} title={`Conversation from ${moment(thread.lastActivityAt) || thread.threadKey.slice(0, 8)}`} sub={thread.assistantId ? `${thread.assistantId}${thread.wakeEnabled ? "" : ", paused"}` : "Same as the inbox"}>{thread.assistantId ? <Button size="small" busy={busy === thread.threadKey} onClick={() => void route(thread, null, true)}>Same as the inbox</Button> : <><Button size="small" disabled={!id.trim()} onClick={() => void route(thread, id.trim(), true)}>Use the ID above</Button><Button size="small" disabled={!id.trim()} onClick={() => void route(thread, id.trim(), false)}>Pause</Button></>}</Row>)}</Rows>}
      <Problem>{error}</Problem>
    </div>
  );
}
