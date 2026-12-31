"use client";

import { t, dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import { ApiError, apiFetch, type SessionCredentials } from "@/lib/api";
import {
  describeComponent, parseManagedResources, parseResourceOptions, parseResourceQuote, parseResourceTypes, resourceLifecycleActions, resourceTitle, type ManagedResource, type ResourceLifecycleAction, type ResourceOptionsView, type ResourceQuoteView,
} from "@/lib/managed-resources";
import { buildProposalDecision, parseDecisionResult, parseTemplateResourceProposals, proposalErrorText, type ProposalChoice, type TemplateResourceProposal } from "@/lib/template-resource-proposals";
import { Button, Dialog, Failed, Field, Loading, Note, Pill, Row, Rows, Select, Switch, useFeedback, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { credits, day, errorText, useCall, words, type Call } from "../reach/common";

interface Scope { spaceId: string; session: SessionCredentials }
const DO: Record<ResourceLifecycleAction, { label: string; title: (name: string) => string; text: string }> = {
  suspend: { label: "Pause", title: (name) => `Pause ${name}?`, text: "It stops sending. You keep paying each month until you cancel." },
  resume: { label: "Turn on", title: (name) => `Turn ${name} on again?`, text: "It can send again." },
  reactivate: { label: "Pay and turn on", title: (name) => `Pay for ${name} and turn it on?`, text: "The month that is still open is charged, then it can send again." },
};

/** Things rented from other companies, through Naelao or the person's own account. Hidden while the server has it off. */
export function Resources({ spaceId, session }: Scope) {
  const { say, confirm } = useFeedback();
  const { bots, botById } = useShell();
  const nameOf = (agent: string) => (bots.find((bot) => bot.default_agent_id === agent) ?? botById(agent))?.name ?? words(agent);
  const call = useCall({ spaceId, session });
  const [adding, setAdding] = React.useState(false);
  const [asked, setAsked] = React.useState<TemplateResourceProposal | null>(null);
  const { data, reload } = useLoad(async () => {
    const quiet = <T,>(work: Promise<T>) => work.catch(() => null);
    const [resources, proposals] = await Promise.all([quiet(call<unknown>("managed-resources").then(parseManagedResources)), quiet(apiFetch<unknown>(`/v1/spaces/${encodeURIComponent(spaceId)}/template-resource-proposals`, { session }).then(parseTemplateResourceProposals))]);
    return { resources, proposals: proposals ?? [] };
  }, [spaceId, session]);
  if (!data) return <Loading rows={2} />;
  const { resources, proposals } = data;
  return (
    <>
      {proposals.length > 0 && <Rows label="A template needs these">{proposals.map((item) => <Row key={item.id} title={words(item.requirementKey)} sub={`${words(item.resourceType)}. ${item.required ? "Needed" : "Optional"}`}>{item.status === "proposed" ? <Button size="small" tone="line" onClick={() => setAsked(item)}>Decide</Button> : <span>{item.status === "approving" ? "Being added" : "Not confirmed yet"}</span>}</Row>)}</Rows>}
      {resources && <Rows label="Rented for you">
        {resources.map((item) => { const name = resourceTitle(item); return (
          <Row key={item.id} title={name} sub={[
            item.mode === "managed" ? "Through Naelao" : "Your own account", item.region?.toUpperCase(), item.assignedAgents.length ? `for ${item.assignedAgents.map(nameOf).join(", ")}` : "no bot uses it", item.price ? `${credits(item.price.credits)} a month` : "",
            item.renewal ? `${item.renewal.cancelAtPeriodEnd ? "ends" : "renews"} ${day(item.renewal.currentPeriodEnd)}${item.renewal.state !== "active" ? ` (${words(item.renewal.state).toLowerCase()})` : ""}` : "",
            `used ${item.usage.operations.toLocaleString(dateLocale())} times, ${credits(item.usage.settledCredits)}${item.usage.heldCredits ? `, ${item.usage.heldCredits} set aside` : ""}`].filter(Boolean).join(", ")}>
            <Pill tone={item.status === "active" ? "green" : undefined}>{item.status === "active" ? "On" : words(item.status)}</Pill>
            {resourceLifecycleActions(item).map((action) => <Button key={action} size="small" tone="line" onClick={() => confirm({ title: DO[action].title(name), text: DO[action].text, yes: DO[action].label, run: async () => { try { await call(`resource-${action}`, { resource_id: item.id }, true); } catch (cause) { throw new Error(errorText(cause)); } await reload(); say(t("t.done")); } })}>{DO[action].label}</Button>)}
          </Row>); })}
        <Row title={resources.length ? "Rent something else" : "Nothing rented yet"} sub="You see the price first"><Button size="small" tone="line" onClick={() => setAdding(true)}>Add</Button></Row>
      </Rows>}
      {adding && <AddResource call={call} onClose={() => setAdding(false)} onAdded={() => { setAdding(false); void reload(); say(t("t.added")); }} />}
      {asked && <Decide proposal={asked} call={call} session={session} spaceId={spaceId} resources={resources ?? []} onClose={() => setAsked(null)} onDone={(text) => { setAsked(null); void reload(); say(text); }} />}
    </>
  );
}

const options = (call: Call, type: string, mode: "managed" | "byok") => call<unknown>("resource-options", { resource_type: type, access_mode: mode }).then(parseResourceOptions);

function AddResource({ call, onClose, onAdded }: { call: Call; onClose: () => void; onAdded: () => void }) {
  const types = useLoad(() => call<unknown>("resource-types").then(parseResourceTypes), [call]);
  const [picked, setPicked] = React.useState("");
  const [mode, setMode] = React.useState<"managed" | "byok">("managed");
  const [from, setFrom] = React.useState("automatic");
  const [quote, setQuote] = React.useState<ResourceQuoteView | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const type = picked || types.data?.[0]?.value || "";
  const offers = useLoad(async (): Promise<ResourceOptionsView | null> => type ? await options(call, type, mode) : null, [call, type, mode]);
  const chosen = offers.data?.options.find((item) => item.offeringId === (from === "automatic" ? offers.data?.selectedOfferingId : from));
  const fresh = () => { setFrom("automatic"); setQuote(null); setError(""); };
  const run = async (work: () => Promise<void>) => { setBusy(true); setError(""); try { await work(); } catch (cause) { setError(errorText(cause)); } finally { setBusy(false); } };
  const price = () => run(async () => {
    const next = parseResourceQuote(await call<unknown>("resource-quote", { resource_type: type, access_mode: mode, ...(from === "automatic" ? {} : { offering_id: from }), ...(chosen ? { region: chosen.region } : {}) }, true));
    if (next) setQuote(next); else setError("No price came back. Try again.");
  });
  const buy = (of: ResourceQuoteView) => run(async () => { await call("resource-provision", { quote_id: of.quoteId, offering_id: of.offeringId, region: of.region }, true); onAdded(); });
  return (
    <Dialog title={quote ? "Add this?" : "What do you need?"} onClose={onClose}>
      {!types.data ? types.error ? <Failed onRetry={() => void types.reload()}>{types.error}</Failed> : <Loading /> : types.data.length === 0 ? <p className="n-lead">Nothing can be rented right now.</p> : quote ? (
        <>
          <ul className="n-md">{quote.components.map((item, index) => <li key={index}>{describeComponent(item)}</li>)}</ul>
          <p><strong>{credits(quote.credits)} now</strong>, at least {credits(quote.minMonthlyCredits)} a month. This price holds until {day(quote.expiresAt)}.</p>
        </>
      ) : (
        <>
          <Field label="What"><Select value={type} onChange={(event) => { setPicked(event.target.value); fresh(); }}>{types.data.map((item) => <option key={item.value} value={item.value}>{item.label}{item.planRequired ? " (paid plan)" : ""}</option>)}</Select></Field>
          <Field label="Account"><Select value={mode} onChange={(event) => { setMode(event.target.value === "byok" ? "byok" : "managed"); fresh(); }}><option value="managed">Naelao looks after it</option><option value="byok">My own account</option></Select></Field>
          {offers.data ? <Field label="Company" hint={from === "automatic" ? offers.data.reason : undefined}><Select value={from} onChange={(event) => setFrom(event.target.value)}><option value="automatic">Let Naelao choose</option>{offers.data.options.map((item) => <option key={item.offeringId} value={item.offeringId}>{item.displayName}</option>)}</Select></Field> : offers.error ? <Note tone="bad">{offers.error}</Note> : <Loading rows={1} />}
          {mode === "byok" && <span className="n-grey">You connect your own account with its key, so there is nothing to pay here.</span>}
        </>)}
      {error && <Note tone="bad">{error}</Note>}
      <div className="n-dialog-end"><Button size="big" onClick={onClose}>Not now</Button>
        {quote ? <Button size="big" tone="dark" busy={busy} disabled={Date.parse(quote.expiresAt) <= Date.now()} onClick={() => void buy(quote)}>Add for {credits(quote.credits)}</Button> : mode === "managed" && <Button size="big" tone="dark" busy={busy} disabled={!chosen} onClick={() => void price()}>See the price</Button>}</div>
    </Dialog>
  );
}

function Decide({ proposal, call, spaceId, session, resources, onClose, onDone }: Scope & { proposal: TemplateResourceProposal; call: Call; resources: ManagedResource[]; onClose: () => void; onDone: (text: string) => void }) {
  // Access is given to the worker behind a bot; bots that share the standard one cannot be told apart here.
  const { bots: all } = useShell();
  const bots = all.flatMap((bot) => bot.default_agent_id ? [{ id: bot.default_agent_id, name: bot.name, key: bot.id }] : []);
  const have = resources.filter((item) => item.resourceType === proposal.resourceType && item.status === "active");
  const offers = useLoad(() => options(call, proposal.resourceType, "managed"), [call, proposal.resourceType]);
  const [pick, setPick] = React.useState<"reuse" | "create" | "skip">(have.length ? "reuse" : "create");
  const [resource, setResource] = React.useState(have[0]?.id ?? "");
  const [offered, setOffered] = React.useState("");
  const [who, setWho] = React.useState<Record<string, string[]>>({});
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const offer = offers.data?.options.find((item) => item.offeringId === (offered || offers.data?.selectedOfferingId)) ?? offers.data?.options[0];
  const choice: ProposalChoice | null = pick === "skip" ? { kind: "skip" } : pick === "reuse" ? resource ? { kind: "reuse", resourceId: resource } : null
    : offer ? { kind: "create", offeringId: offer.offeringId, region: offer.region, minMonthlyCredits: offer.minMonthlyCredits, initialCredits: offer.initialCredits } : null;
  const decide = async () => {
    if (!choice) return;
    setBusy(true); setError("");
    try {
      const people = Object.fromEntries(Object.entries(who).map(([role, ids]) => [role, ids.join(",")]));
      const result = parseDecisionResult(await apiFetch<unknown>(`/v1/spaces/${encodeURIComponent(spaceId)}/template-resource-proposals`, { session, method: "POST", body: JSON.stringify(buildProposalDecision(proposal, choice, people)) }));
      const missed = result?.grants.filter((grant) => grant.status !== "granted").length ?? 0;
      onDone(missed ? `Done, but ${missed} bot${missed === 1 ? "" : "s"} did not get access` : "Done");
    } catch (cause) { setError(proposalErrorText(cause instanceof ApiError ? cause.errorCode : null)); setBusy(false); }
  };
  return (
    <Dialog title={words(proposal.requirementKey)} onClose={onClose}>
      <Field label="What to do"><Select value={pick} onChange={(event) => setPick(event.target.value as typeof pick)}>{have.length > 0 && <option value="reuse">Use one you have</option>}<option value="create">Rent a new one</option>{!proposal.required && <option value="skip">Skip it</option>}</Select></Field>
      {pick === "reuse" && <Field label="Which one"><Select value={resource} onChange={(event) => setResource(event.target.value)}>{have.map((item) => <option key={item.id} value={item.id}>{resourceTitle(item)}</option>)}</Select></Field>}
      {pick === "create" && (!offers.data ? offers.error ? <Failed onRetry={() => void offers.reload()}>{offers.error}</Failed> : <Loading rows={2} /> : !offer ? <Note>No company offers this right now.</Note> : (
        <>
          <Field label="Company"><Select value={offer.offeringId} onChange={(event) => setOffered(event.target.value)}>{offers.data.options.map((item) => <option key={item.offeringId} value={item.offeringId}>{item.displayName}</option>)}</Select></Field>
          <ul className="n-md">{offer.components.map((item, index) => <li key={index}>{describeComponent(item)}</li>)}</ul>
          <p><strong>{credits(offer.initialCredits)} now</strong>, at least {credits(offer.minMonthlyCredits)} a month.</p>
        </>))}
      {pick !== "skip" && proposal.grants.map((grant) => <Rows key={grant.roleKey} label={`Bots that may use it as ${words(grant.roleKey).toLowerCase()}`}>{bots.map((bot) => { const now = who[grant.roleKey] ?? []; return <Row key={bot.key} title={bot.name} sub={grant.actions.map(words).join(", ")}><Switch label={`${bot.name}, ${words(grant.roleKey)}`} on={now.includes(bot.id)} onChange={(on) => setWho({ ...who, [grant.roleKey]: on ? [...now, bot.id] : now.filter((id) => id !== bot.id) })} /></Row>; })}</Rows>)}
      {error && <Note tone="bad">{error}</Note>}
      <div className="n-dialog-end"><Button size="big" onClick={onClose}>Not now</Button><Button size="big" tone="dark" busy={busy} disabled={!choice} onClick={() => void decide()}>{pick === "skip" ? "Skip it" : pick === "create" && offer ? `Rent it for ${credits(offer.initialCredits)}` : "Use it"}</Button></div>
    </Dialog>
  );
}
