"use client";

import * as React from "react";
import { Button, FormInput } from "@naelao/ui";
import { assistantMailApi, type ManagedServiceDashboard, type SessionCredentials } from "@/lib/api";
import { ManagedResourcesSection } from "@/components/ManagedResourcesSection";
import { TemplateResourceProposals } from "@/components/TemplateResourceProposals";

function title(value: string) {
  return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

type CostProvenance = "operator_imported" | "provider_api_observed";
type CostBudgetGroup = { provider: string; serviceId: string; provenance: CostProvenance; currency: string; observedProviderCostMicros: number;
  limitProviderCostMicros: number | null; thresholdReached: boolean; emailAlertsEnabled: boolean };
function providerCostBudgetGroups(dashboard: ManagedServiceDashboard): CostBudgetGroup[] {
  const groups = new Map<string, CostBudgetGroup>();
  const keyOf = (row: { provider:string;serviceId:string;provenance:CostProvenance;currency:string }) =>
    `${row.provider}:${row.serviceId}:${row.provenance}:${row.currency}`;
  for (const cost of dashboard.providerCosts30d) {
    const key = keyOf(cost);
    const current = groups.get(key) ?? { provider:cost.provider,serviceId:cost.serviceId,provenance:cost.provenance,
      currency:cost.currency,observedProviderCostMicros:0,limitProviderCostMicros:null,thresholdReached:false,emailAlertsEnabled:false };
    current.observedProviderCostMicros += cost.providerCostMicros;
    groups.set(key,current);
  }
  // These receipts stay in the decision reservation ledger, but share the existing
  // provider-observed threshold and alert path without duplicating rows in a second table.
  for (const cost of dashboard.decisionModelCosts30d) {
    const row={provider:"openrouter",serviceId:"decision-model",provenance:"provider_api_observed" as const,currency:"USD"};
    const key=keyOf(row);
    const current=groups.get(key)??{...row,observedProviderCostMicros:0,limitProviderCostMicros:null,thresholdReached:false,emailAlertsEnabled:false};
    current.observedProviderCostMicros+=cost.providerCostMicros;
    groups.set(key,current);
  }
  for (const budget of dashboard.providerCostBudgets30d) {
    const key = keyOf(budget);
    const current = groups.get(key) ?? { provider:budget.provider,serviceId:budget.serviceId,provenance:budget.provenance,
      currency:budget.currency,observedProviderCostMicros:0,limitProviderCostMicros:null,thresholdReached:false,emailAlertsEnabled:false };
    current.limitProviderCostMicros = budget.limitProviderCostMicros;
    current.thresholdReached = budget.thresholdReached;
    current.emailAlertsEnabled = budget.emailAlertsEnabled;
    groups.set(key,current);
  }
  return [...groups.values()].sort((a,b) => keyOf(a).localeCompare(keyOf(b)));
}
function providerCostBudgetKey(group: CostBudgetGroup) {
  return `${group.provider}:${group.serviceId}:${group.provenance}:${group.currency}`;
}
function costMicrosToInput(value: number): string {
  return (value / 1_000_000).toFixed(6).replace(/\.?0+$/, "");
}
function formatProviderCost(value: number, currency: string): string {
  const amount = value / 1_000_000;
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount); }
  catch { return `${amount.toFixed(6)} ${currency}`; }
}
function currencyLimitToMicros(value: string): number | null {
  const match = /^(\d{1,7})(?:\.(\d{1,6}))?$/.exec(value.trim());
  if (!match) return null;
  const micros = BigInt(match[1]!) * 1_000_000n + BigInt((match[2] ?? "").padEnd(6,"0"));
  return micros > 0n && micros <= 1_000_000_000_000n ? Number(micros) : null;
}

export function ManagedServicesPanel({ spaceId, session }: { spaceId: string; session: SessionCredentials }) {
  const [dashboard, setDashboard] = React.useState<ManagedServiceDashboard | null>(null);
  const [error, setError] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [notice, setNotice] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [refreshVersion, setRefreshVersion] = React.useState(0);
  const [higgsfieldKey, setHiggsfieldKey] = React.useState("");
  const [higgsfieldPrompt, setHiggsfieldPrompt] = React.useState("");
  const [higgsfieldEstimate, setHiggsfieldEstimate] = React.useState<{ id: string; amountUsd: string; expiresAt: string } | null>(null);
  const [higgsfieldRequest, setHiggsfieldRequest] = React.useState<{ id: string; status: string; estimatedUsd: string; videoUrl?: string; expiresAt?: string | null } | null>(null);
  const [higgsfieldRequests, setHiggsfieldRequests] = React.useState<Array<{ id: string; status: string; estimatedUsd: string; videoUrl?: string; expiresAt?: string | null }>>([]);
  const [higgsfieldIdempotencyKey, setHiggsfieldIdempotencyKey] = React.useState("");
  const [higgsfieldBusy, setHiggsfieldBusy] = React.useState(false);
  const [managedModelId, setManagedModelId] = React.useState("");
  const [managedModelPrompt, setManagedModelPrompt] = React.useState("");
  const [managedModelQuote, setManagedModelQuote] = React.useState<{quoteId:string;credits:number;creditUnit:string;priceVersion:string;maxOutputTokens:number;expiresAt:string}|null>(null);
  const [managedModelResult, setManagedModelResult] = React.useState<{ operationId:string;status:string;output?:string;errorCode?:string;credits:number;priceVersion:string } | null>(null);
  const [managedModelBusy, setManagedModelBusy] = React.useState(false);
  const [managedModelError, setManagedModelError] = React.useState("");
  const [managedModelIdempotencyKey, setManagedModelIdempotencyKey] = React.useState("");
  const [costBudgetInputs, setCostBudgetInputs] = React.useState<Record<string,string>>({});
  const [costBudgetEmailInputs, setCostBudgetEmailInputs] = React.useState<Record<string,boolean>>({});

  React.useEffect(() => {
    let current = true;
    setLoading(true);
    setError("");
    assistantMailApi<ManagedServiceDashboard>(spaceId, session, { action: "managed-service-dashboard" })
      .then((result) => { if (current) setDashboard(result); })
      .catch((failure) => { if (current) setError(failure instanceof Error ? failure.message : "Managed services are unavailable"); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [spaceId, session, refreshVersion]);

  const higgsfield = dashboard?.capabilities.find((capability) => capability.provider === "higgsfield" && capability.serviceId === "kling-video-v4-text-to-video");
  const higgsfieldAvailable = dashboard?.higgsfieldByoEnabled === true && higgsfield?.state === "verified"
    && higgsfield.accountModes.includes("user_connected") && higgsfield.regions.includes("global")
    && ["estimate", "generate", "status", "cancel", "delete"].every((operation) => higgsfield.operations.includes(operation));
  const higgsfieldAccount = dashboard?.accounts.find((account) => account.provider === "higgsfield" && account.status === "active");
  const higgsfieldAccountId = higgsfieldAccount?.id ?? null;

  React.useEffect(() => {
    setManagedModelId((current) => dashboard?.managedModels.some((model) => model.modelId === current)
      ? current : dashboard?.managedModels[0]?.modelId ?? "");
  }, [dashboard]);

  React.useEffect(() => {
    if (!dashboard) return;
    setCostBudgetInputs(Object.fromEntries(dashboard.providerCostBudgets30d.map(budget => [
      `${budget.provider}:${budget.serviceId}:${budget.provenance}:${budget.currency}`,
      costMicrosToInput(budget.limitProviderCostMicros),
    ])));
    setCostBudgetEmailInputs(Object.fromEntries(dashboard.providerCostBudgets30d.map(budget => [
      `${budget.provider}:${budget.serviceId}:${budget.provenance}:${budget.currency}`,
      budget.emailAlertsEnabled,
    ])));
  }, [dashboard]);

  async function saveProviderCostBudget(group: CostBudgetGroup, clear = false) {
    const key = providerCostBudgetKey(group);
    const limit = clear ? null : currencyLimitToMicros(costBudgetInputs[key] ?? "");
    if (!clear && limit === null) {
      setError(`Enter a positive ${group.currency} threshold of up to 1,000,000.`);
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await assistantMailApi(spaceId, session, { action:"managed-service-cost-budget", provider:group.provider,
        service_id:group.serviceId, provenance:group.provenance, currency:group.currency, limit_provider_cost_micros:limit,
        email_alerts_enabled: clear ? false : costBudgetEmailInputs[key] === true }, true);
      setNotice(clear ? "Cost threshold removed." : "Rolling 30-day cost threshold saved.");
      setRefreshVersion(version => version + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save provider cost threshold");
    } finally {
      setBusy(false);
    }
  }

  async function acknowledgeProviderCostAlert(alertId:string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await assistantMailApi(spaceId,session,{action:"managed-service-cost-alert-ack",alert_id:alertId},true);
      setNotice("Provider cost alert acknowledged.");
      setRefreshVersion(version=>version+1);
    } catch(failure) {
      setError(failure instanceof Error?failure.message:"Could not acknowledge provider cost alert");
    } finally {
      setBusy(false);
    }
  }

  async function quoteManagedModel() {
    const model = dashboard?.managedModels.find((candidate) => candidate.modelId === managedModelId);
    if (!model || !managedModelPrompt.trim()) return;
    setManagedModelBusy(true); setManagedModelError(""); setManagedModelResult(null); setManagedModelQuote(null);
    try {
      const quote = await assistantMailApi<{quoteId:string;credits:number;creditUnit:string;priceVersion:string;maxOutputTokens:number;expiresAt:string}>(spaceId, session,
        { action:"managed-model-quote", model_id:model.modelId, prompt:managedModelPrompt }, true);
      setManagedModelQuote(quote);
      setManagedModelIdempotencyKey("");
    } catch (failure) {
      setManagedModelError(failure instanceof Error ? failure.message : "Managed model quote failed");
    } finally { setManagedModelBusy(false); }
  }

  async function runManagedModel() {
    const model = dashboard?.managedModels.find((candidate) => candidate.modelId === managedModelId);
    if (!model || !managedModelPrompt.trim() || !managedModelQuote) return;
    if (!window.confirm(`Send this prompt to Cloudflare Workers AI? The organization will be charged exactly ${managedModelQuote.credits.toLocaleString()} Naelao credits (${managedModelQuote.priceVersion}); output is capped at ${managedModelQuote.maxOutputTokens.toLocaleString()} tokens. The provider charge is billed separately to Naelao's Cloudflare account.`)) return;
    const idempotencyKey = managedModelIdempotencyKey || crypto.randomUUID().replaceAll("-", "");
    setManagedModelIdempotencyKey(idempotencyKey);
    setManagedModelBusy(true); setManagedModelError(""); setManagedModelResult(null);
    try {
      const result = await assistantMailApi<{ operationId:string;status:string;output?:string;errorCode?:string;credits:number;priceVersion:string }>(spaceId, session,
        { action:"managed-model-run", model_id:model.modelId, prompt:managedModelPrompt, quote_id:managedModelQuote.quoteId,
          idempotency_key:idempotencyKey, confirmed:true }, true);
      setManagedModelResult(result);
      if (result.status === "complete") { setManagedModelIdempotencyKey(""); setManagedModelQuote(null); }
    } catch (failure) {
      setManagedModelError(failure instanceof Error ? failure.message : "Managed model request failed");
    } finally { setManagedModelBusy(false); }
  }

  React.useEffect(() => {
    let current = true;
    if (!higgsfieldAccountId) { setHiggsfieldRequests([]); setHiggsfieldRequest(null); return () => { current = false; }; }
    assistantMailApi<{ requests: typeof higgsfieldRequests }>(spaceId, session,
      { action: "higgsfield-requests", ...(higgsfieldAccount?.projectId ? { projectId: higgsfieldAccount.projectId } : {}), account_id: higgsfieldAccountId }, true)
      .then((result) => { if (current) { setHiggsfieldRequests(result.requests); setHiggsfieldRequest(result.requests[0] ?? null); } })
      .catch(() => { if (current) setError("Higgsfield request history is unavailable"); });
    return () => { current = false; };
  }, [spaceId, session, higgsfieldAccountId, higgsfieldAccount?.projectId]);

  async function higgsfieldAction(action: string, args: Record<string, unknown>) {
    setHiggsfieldBusy(true);
    setError("");
    try {
      const scopedAccount = dashboard?.accounts.find((account) => account.id === args.account_id);
      return await assistantMailApi<Record<string, any>>(spaceId, session,
        { action, ...(scopedAccount?.projectId ? { projectId: scopedAccount.projectId } : {}), ...args }, true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Higgsfield action failed");
      return null;
    } finally { setHiggsfieldBusy(false); }
  }

  async function connectHiggsfield() {
    const result = await higgsfieldAction("higgsfield-connect", { api_key: higgsfieldKey });
    if (!result) return;
    setHiggsfieldKey("");
    setNotice("Your customer billed Higgsfield account is connected.");
    setRefreshVersion((version) => version + 1);
  }

  async function shareHiggsfieldAgentPort() {
    if (!higgsfieldAccount || !window.confirm("Share only the estimate and video generation actions with this assistant through AgentPort? The API key stays in your UserPort connection, and provider charges remain on your Higgsfield account.")) return;
    const result = await higgsfieldAction("higgsfield-agentport-share", { account_id: higgsfieldAccount.id });
    if (!result?.shared) return;
    setNotice("Higgsfield estimate and generation actions are shared with this assistant through AgentPort.");
    setRefreshVersion((version) => version + 1);
  }

  async function revokeHiggsfieldAgentPort() {
    if (!higgsfieldAccount || !window.confirm("Revoke this assistant's AgentPort access to your Higgsfield account?")) return;
    const result = await higgsfieldAction("higgsfield-agentport-revoke", { account_id: higgsfieldAccount.id });
    if (!result?.revoked) return;
    setNotice("Higgsfield AgentPort access has been revoked.");
    setRefreshVersion((version) => version + 1);
  }

  async function estimateHiggsfield() {
    if (!higgsfieldAccount) return;
    const result = await higgsfieldAction("higgsfield-estimate", { account_id: higgsfieldAccount.id, request: { prompt: higgsfieldPrompt } });
    if (!result?.estimate) return;
    setHiggsfieldEstimate(result.estimate);
    setNotice("Higgsfield returned an account specific estimate. Review it before generation.");
  }

  async function submitHiggsfield() {
    if (!higgsfieldAccount || !higgsfieldEstimate) return;
    const idem = higgsfieldIdempotencyKey || crypto.randomUUID().replaceAll("-", "");
    setHiggsfieldIdempotencyKey(idem);
    const result = await higgsfieldAction("higgsfield-submit", { account_id: higgsfieldAccount.id,
      estimate_id: higgsfieldEstimate.id, confirmed_usd: higgsfieldEstimate.amountUsd, idempotency_key: idem,
      request: { prompt: higgsfieldPrompt } });
    if (!result) return;
    if (result.requiresConfirmation && result.estimate) {
      setHiggsfieldEstimate(result.estimate);
      setNotice("The provider estimate changed. Review the new amount before confirming.");
      return;
    }
    if (result.request) setHiggsfieldRequest(result.request);
    if (result.submitted) {
      setHiggsfieldEstimate(null);
      setHiggsfieldPrompt("");
      setHiggsfieldIdempotencyKey("");
      const history = await higgsfieldAction("higgsfield-requests", { account_id: higgsfieldAccount.id });
      if (history?.requests) setHiggsfieldRequests(history.requests);
      setNotice("Generation was accepted by Higgsfield. Refresh its status to see the result.");
    } else if (result.request?.status === "unknown") {
      setHiggsfieldEstimate(null);
      setNotice("Higgsfield has not confirmed the request outcome. The same provider idempotency key is preserved. Get a fresh estimate, review it, then retry this request safely.");
    }
  }

  async function refreshHiggsfield() {
    if (!higgsfieldAccount || !higgsfieldRequest) return;
    const result = await higgsfieldAction("higgsfield-status", { account_id: higgsfieldAccount.id, request_id: higgsfieldRequest.id });
    if (result?.request) setHiggsfieldRequest(result.request);
    const history = await higgsfieldAction("higgsfield-requests", { account_id: higgsfieldAccount.id });
    if (history?.requests) setHiggsfieldRequests(history.requests);
  }

  return (
    <section className="settings-section" aria-labelledby="managed-services-heading">
      <h3 id="managed-services-heading">Managed services</h3>
      <p>Provider eligibility, connected account ownership, operation status, and shared credit usage for this Space.</p>
      {loading ? <p>Loading managed service status…</p> : error ? (
        <>
          <p role="status">{error.includes("owner_authorization_required") ? "An owner or admin can view managed service controls." : error}</p>
        </>
      ) : dashboard ? (
        <>
          {notice && <p role="status">{notice}</p>}
          <p>Current plan: <strong>{title(dashboard.planTier)}</strong>. Credit totals use the last 30 days.</p>
          <ManagedResourcesSection spaceId={spaceId} session={session} />
          <TemplateResourceProposals spaceId={spaceId} session={session} />
          <div className="settings-block">
            <div className="settings-row-label">Managed model inference</div>
            <p className="settings-row-sub">Only operator approved models appear here. Each request uses the organization's shared credit quota and sends the prompt to Naelao's Cloudflare account; Cloudflare bills Naelao separately. The global provider route does not promise data residency. Prompts are not retained by this feature; encrypted results expire after seven days.</p>
            {dashboard.managedModels.length === 0 ? (
              <p className="settings-row-sub">Unavailable until an operator verifies an exact Cloudflare model, region and fixed credit price for this plan.</p>
            ) : (
              <div style={{ display:"grid",gap:8,maxWidth:720 }}>
                <label htmlFor="managed-model-choice">Model</label>
                <select id="managed-model-choice" value={managedModelId} onChange={(event) => { setManagedModelId(event.target.value); setManagedModelIdempotencyKey(""); setManagedModelQuote(null); setManagedModelResult(null); }}>
                  {dashboard.managedModels.map((model) => <option key={`${model.modelId}:${model.region}`} value={model.modelId}>
                    {model.modelId} · {model.region} · {model.creditsPerOperation.toLocaleString()} credits
                  </option>)}
                </select>
                <label htmlFor="managed-model-prompt">Prompt</label>
                <textarea id="managed-model-prompt" maxLength={8000} rows={5} value={managedModelPrompt}
                  onChange={(event) => { setManagedModelPrompt(event.target.value); setManagedModelIdempotencyKey(""); setManagedModelQuote(null); setManagedModelResult(null); }} />
                <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
                  <Button size="sm" disabled={managedModelBusy || !managedModelPrompt.trim() || !managedModelId}
                    onClick={() => void quoteManagedModel()}>{managedModelBusy ? "Checking quote…" : "Get operation quote"}</Button>
                  <Button size="sm" disabled={managedModelBusy || !managedModelQuote || Date.parse(managedModelQuote.expiresAt) <= Date.now()}
                    onClick={() => void runManagedModel()}>{managedModelBusy ? "Running…" : "Confirm and run"}</Button>
                </div>
                {managedModelQuote && <p className="settings-row-sub">Quote: {managedModelQuote.credits.toLocaleString()} Naelao credits · {managedModelQuote.priceVersion} · up to {managedModelQuote.maxOutputTokens.toLocaleString()} tokens · expires {new Date(managedModelQuote.expiresAt).toLocaleTimeString()}.</p>}
                {managedModelError && <p role="status">{managedModelError} {managedModelIdempotencyKey ? "Retrying with the same request key will not run it twice." : ""}</p>}
                {managedModelResult && <div className="settings-row-sub">
                  Request {title(managedModelResult.status)} · {managedModelResult.credits.toLocaleString()} credits · {managedModelResult.priceVersion}
                  {managedModelResult.errorCode ? ` · ${managedModelResult.errorCode}` : ""}
                  {managedModelResult.output !== undefined && <pre style={{ maxHeight:320,overflow:"auto",whiteSpace:"pre-wrap",overflowWrap:"anywhere" }}>{managedModelResult.output}</pre>}
                </div>}
              </div>
            )}
          </div>
          <div className="settings-block">
            <div className="settings-row-label">Higgsfield · Kling 4.0 Text to Video</div>
            <p className="settings-row-sub">This uses your Higgsfield API balance. Naelao does not charge managed service credits for these customer owned requests. Completed media remains available only for the provider retention period unless you download it yourself.</p>
            {!higgsfieldAvailable ? (
              <p className="settings-row-sub">Unavailable while the integration gate is closed. Current Higgsfield API terms require end user terms, age and likeness consent controls, and written permission for standalone resale or service bureau use. Operator and product approval is still pending.</p>
            ) : !higgsfieldAccount ? (
              <div style={{ display: "grid", gap: 8, maxWidth: 560 }}>
                <p className="settings-row-sub">Connect an API key and secret from your Higgsfield developer account. Credentials are encrypted and available only to your owner scoped provider requests.</p>
                <FormInput aria-label="Higgsfield API key and secret" type="password" autoComplete="off" placeholder="KEY_ID:KEY_SECRET" value={higgsfieldKey} onChange={(event) => setHiggsfieldKey(event.target.value)} />
                <div><Button size="sm" disabled={higgsfieldBusy || higgsfieldKey.length < 16} onClick={() => void connectHiggsfield()}>{higgsfieldBusy ? "Connecting…" : "Connect customer owned account"}</Button></div>
              </div>
            ) : (
              <div style={{ display: "grid", gap: 8, maxWidth: 640 }}>
                <p className="settings-row-sub">Connected customer owned account · provider payer: you · model: Kling 4.0 Text to Video.</p>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {higgsfieldAccount.agentPortLinkStatus === "active"
                    ? <Button size="sm" variant="secondary" disabled={higgsfieldBusy} onClick={() => void revokeHiggsfieldAgentPort()}>Revoke AgentPort access</Button>
                    : <Button size="sm" variant="secondary" disabled={higgsfieldBusy || ["pending", "revoking"].includes(higgsfieldAccount.agentPortLinkStatus ?? "")}
                        onClick={() => void shareHiggsfieldAgentPort()}>{higgsfieldAccount.agentPortLinkStatus === "unknown" ? "Retry AgentPort link sync" : "Share estimate and generation with assistant"}</Button>}
                </div>
                <label htmlFor="higgsfield-prompt">Video prompt</label>
                <textarea id="higgsfield-prompt" maxLength={10000} value={higgsfieldPrompt} onChange={(event) => { setHiggsfieldPrompt(event.target.value); setHiggsfieldEstimate(null); }} rows={5} />
                {!higgsfieldEstimate ? <div><Button size="sm" disabled={higgsfieldBusy || !higgsfieldPrompt.trim()} onClick={() => void estimateHiggsfield()}>{higgsfieldBusy ? "Estimating…" : "Get provider estimate"}</Button></div> : (
                  <div>
                    <p>Higgsfield estimate: <strong>${higgsfieldEstimate.amountUsd} USD</strong> through {new Date(higgsfieldEstimate.expiresAt).toLocaleTimeString()}.</p>
                    <Button size="sm" disabled={higgsfieldBusy} onClick={() => void submitHiggsfield()}>{higgsfieldBusy ? "Submitting…" : `Generate for $${higgsfieldEstimate.amountUsd}`}</Button>
                  </div>
                )}
                {higgsfieldRequest && <div className="settings-row-sub">
                  Request status: <strong>{title(higgsfieldRequest.status)}</strong> · estimated charge ${higgsfieldRequest.estimatedUsd} USD
                  {higgsfieldRequest.expiresAt ? ` · provider media expires ${new Date(higgsfieldRequest.expiresAt).toLocaleString()}` : ""}
                  {higgsfieldRequest.videoUrl && <div><a href={higgsfieldRequest.videoUrl} target="_blank" rel="noreferrer">Open provider hosted video</a></div>}
                  <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                    <Button size="sm" disabled={higgsfieldBusy} onClick={() => void refreshHiggsfield()}>Refresh status</Button>
                    {higgsfieldRequest.status === "queued" && <Button size="sm" disabled={higgsfieldBusy} onClick={() => void higgsfieldAction("higgsfield-cancel", { account_id: higgsfieldAccount.id, request_id: higgsfieldRequest.id }).then((result) => { if (result?.request) { setHiggsfieldRequest(result.request); setHiggsfieldRequests((items) => items.map((item) => item.id === result.request.id ? result.request : item)); } })}>Cancel queued request</Button>}
                    {["completed", "failed", "nsfw", "canceled"].includes(higgsfieldRequest.status) && <Button size="sm" disabled={higgsfieldBusy} onClick={() => void higgsfieldAction("higgsfield-delete", { account_id: higgsfieldAccount.id, request_id: higgsfieldRequest.id }).then((result) => { if (result?.request) { setHiggsfieldRequest(result.request); setHiggsfieldRequests((items) => items.map((item) => item.id === result.request.id ? result.request : item)); } })}>Delete provider request data</Button>}
                  </div>
                </div>}
                {higgsfieldRequests.length > 1 && <div>
                  <div className="settings-row-label">Recent generations</div>
                  <ul>{higgsfieldRequests.map((request) => <li key={request.id}>
                    <button type="button" onClick={() => setHiggsfieldRequest(request)}>{title(request.status)} · ${request.estimatedUsd} USD · {request.id.slice(0, 12)}</button>
                  </li>)}</ul>
                </div>}
                <div><Button size="sm" disabled={higgsfieldBusy} onClick={() => void higgsfieldAction("higgsfield-disconnect", { account_id: higgsfieldAccount.id }).then((result) => { if (result?.revoked) { setHiggsfieldRequest(null); setHiggsfieldEstimate(null); setRefreshVersion((version) => version + 1); } })}>Disconnect and erase saved credentials</Button></div>
              </div>
            )}
          </div>
          {dashboard.capabilities.length === 0 ? <p>No provider capabilities are registered.</p> : (
            <div style={{ display: "grid", gap: 10 }}>
              {dashboard.capabilities.map((capability) => (
                <div key={`${capability.provider}:${capability.serviceId}`} className="settings-block">
                  <div className="settings-row" style={{ flexWrap: "wrap", gap: 8 }}>
                    <div>
                      <div className="settings-row-label">{title(capability.provider)} · {capability.serviceId}</div>
                      <div className="settings-row-sub">
                        {title(capability.state)} · {capability.isolationModel} · {capability.regions.length ? capability.regions.join(", ") : "no verified region"}
                      </div>
                    </div>
                    <div className="settings-row-sub">{capability.providerConfiguration.ready ? "Provider configured" : "Provider setup incomplete"}</div>
                  </div>
                  {capability.entitlements.length > 0 ? (
                    <ul>
                      {capability.entitlements.map((entitlement) => (
                        <li key={`${entitlement.operation}:${entitlement.region}`}>
                          {title(entitlement.operation)} in {entitlement.region}: {entitlement.creditsPerOperation
                            ? `${entitlement.creditsPerOperation.toLocaleString()} fixed credits (maximum ${entitlement.maxCreditsPerOperation.toLocaleString()})`
                            : `up to ${entitlement.maxCreditsPerOperation.toLocaleString()} credits per operation`}
                          {entitlement.maxOperationsPerPeriod ? `, ${entitlement.maxOperationsPerPeriod} per period` : ""}
                          {entitlement.eligibleForConfiguredRegion ? " · current region" : " · region not selected for this worker"}
                        </li>
                      ))}
                    </ul>
                  ) : <p className="settings-row-sub">No active plan entitlement is configured. This provider cannot be provisioned from this Space.</p>}
                  {capability.state === "verified" ? (
                    <p className="settings-row-sub" role="note">
                      Verified setup scope: operations {capability.operations.map(title).join(", ") || "none"}; account modes {capability.accountModes.map(title).join(", ") || "none"}; regions {capability.regions.join(", ") || "none"}. This record is valid until {capability.validUntil ? new Date(capability.validUntil).toLocaleString() : "unknown"}. It does not confirm an account is connected or live provider availability; authorization and entitlement are checked separately.
                    </p>
                  ) : <p className="settings-row-sub" role="note">Setup guidance is unavailable until the latest provider capability has current operator verification.</p>}
                </div>
              ))}
            </div>
          )}

          <h4>Connected service accounts</h4>
          {dashboard.accounts.length === 0 ? <p>No managed service accounts are linked to this Space.</p> : (
            <div className="settings-block">
              {dashboard.accounts.map((account) => (
                <div className="settings-row" key={account.id} style={{ flexWrap: "wrap", gap: 8 }}>
                  <div>
                    <div className="settings-row-label">{title(account.provider)} · {account.serviceId}</div>
                    <div className="settings-row-sub">{title(account.connectionMode)} · owned by {title(account.ownerType)} · provider payer: {title(account.providerPayerType)} · credits payer: {account.creditPayerType ? title(account.creditPayerType) : "none"}</div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span>{title(account.status)}{account.region ? ` · ${account.region}` : ""}</span>
                  </div>
                </div>
              ))}
            </div>
          )}

          <h4>Credit usage</h4>
          {dashboard.usage30d.length === 0 ? <p>No managed service credits were reserved in the last 30 days.</p> : (
            <ul>{dashboard.usage30d.map((usage) => (
              <li key={`${usage.provider}:${usage.serviceId}`}>
                {title(usage.provider)}: {usage.settledCredits.toLocaleString()} settled credits, {usage.heldCredits.toLocaleString()} held, {usage.operations} operations
              </li>
            ))}</ul>
          )}

          <h4>Provider cost receipts</h4>
          {dashboard.providerCosts30d.length === 0 ? (
            <p>No provider cost observations or operator-imported receipts are recorded for the last 30 days. Provider costs are separate from these customer credit charges.</p>
          ) : (
            <ul>{dashboard.providerCosts30d.map((cost) => (
              <li key={`${cost.provider}:${cost.serviceId}:${cost.usageKind}:${cost.currency}:${cost.provenance}`}>
                {title(cost.provider)} {title(cost.usageKind)}: {new Intl.NumberFormat(undefined, { style: "currency", currency: cost.currency }).format(cost.providerCostMicros / 1_000_000)}
                {cost.provenance === "operator_imported"
                  ? ` from ${cost.receiptCount} operator-imported receipt${cost.receiptCount === 1 ? "" : "s"}`
                  : ` from ${cost.receiptCount} provider API observation${cost.receiptCount === 1 ? "" : "s"}`}
              </li>
            ))}</ul>
          )}
          {dashboard.providerCosts30d.some((cost) => cost.provenance === "provider_api_observed") &&
            <p>Provider API observations are not invoice reconciliation. Actual provider statements may include charges outside these measured operations.</p>}

          <h4>Decision model provider costs</h4>
          {dashboard.decisionModelCosts30d.length === 0 ? (
            <p>No settled OpenRouter decision-cost receipts are recorded for the last 30 days.</p>
          ) : (
            <ul>{dashboard.decisionModelCosts30d.map((cost) => (
              <li key={`${cost.modelId}:${cost.evidenceSource}`}>
                OpenRouter {cost.modelId}: {new Intl.NumberFormat(undefined, { style: "currency", currency: cost.currency }).format(cost.providerCostMicros / 1_000_000)}
                {` from ${cost.receiptCount} settled decision receipt${cost.receiptCount === 1 ? "" : "s"} (${cost.evidenceSource.replaceAll("_", " ")})`}
              </li>
            ))}</ul>
          )}
          {dashboard.decisionModelCosts30d.length > 0 &&
            <p>These costs come from settled per-generation provider receipts. They are separate from Naelao credits and do not reconcile the provider invoice.</p>}

          <h4>Rolling 30-day cost thresholds</h4>
          <p>Threshold crossings are stored as owner dashboard alerts using the selected evidence source and currency. They do not stop provider operations or reconcile invoices.</p>
          <h4>Unacknowledged provider cost alerts</h4>
          {dashboard.providerCostAlerts.length===0 ? <p>No unacknowledged threshold crossings.</p> : (
            <ul style={{ display:"grid",gap:8,paddingLeft:20 }}>
              {dashboard.providerCostAlerts.map(alert=><li key={alert.id}>
                {title(alert.provider)} · {alert.serviceId} · {alert.provenance.replaceAll("_"," ")}: recorded cost
                {" "}{formatProviderCost(alert.observedProviderCostMicros,alert.currency)} reached the
                {" "}{formatProviderCost(alert.limitProviderCostMicros,alert.currency)} rolling 30-day threshold.
                <div style={{ color:"var(--text3)",fontSize:11 }}>
                  {new Date(alert.createdAt).toLocaleString()} · {alert.windowStart} – {alert.windowEnd}
                  {alert.pushDeliveryStatus === "delivered" ? " · Browser push sent" :
                    alert.pushDeliveryStatus === "no_subscription" ? " · No browser push subscription" :
                    alert.pushDeliveryStatus === "suppressed" ? " · Browser push suppressed" :
                    alert.pushDeliveryStatus === "ambiguous" ? " · Browser push outcome unknown; check notification status" :
                    alert.pushDeliveryStatus ? " · Browser push pending" : " · Browser push not queued"}
                  {alert.emailDeliveryStatus === "provider_accepted" ? " · Email accepted by provider; inbox delivery is unverified" :
                    alert.emailDeliveryStatus === "provider_rejected" ? " · Email provider rejected the request" :
                    alert.emailDeliveryStatus === "ambiguous" ? " · Email outcome unknown; automatic resend is paused" :
                    alert.emailDeliveryStatus === "suppressed" ? " · Email suppressed after authorization or opt-in changed" :
                    alert.emailDeliveryStatus === "no_recipient" ? " · No active account email is available" :
                    alert.emailDeliveryStatus ? " · Email pending" : " · Email not opted in"}
                </div>
                <Button size="sm" variant="secondary" disabled={busy} onClick={()=>void acknowledgeProviderCostAlert(alert.id)}>Acknowledge</Button>
              </li>)}
            </ul>
          )}
          {providerCostBudgetGroups(dashboard).length === 0 ? <p>Cost thresholds become available when provider cost evidence is recorded.</p> : (
            <div style={{ display:"grid",gap:10 }}>
              {providerCostBudgetGroups(dashboard).map(group => {
                const key=providerCostBudgetKey(group);
                return <div key={key} style={{ border:"1px solid var(--border)",borderRadius:8,padding:10 }}>
                  <strong>{title(group.provider)} · {group.serviceId} · {group.provenance.replaceAll("_"," ")}</strong>
                  <div style={{ color:"var(--text3)",fontSize:12,margin:"4px 0 8px" }}>
                    Recorded in the last 30 days: {formatProviderCost(group.observedProviderCostMicros,group.currency)}
                    {group.thresholdReached && <strong role="status" style={{ color:"var(--danger, #b42318)",marginLeft:8 }}>Dashboard threshold reached</strong>}
                  </div>
                  <div style={{ display:"flex",gap:8,alignItems:"center",flexWrap:"wrap" }}>
                    <label style={{ fontSize:12 }}>Alert threshold ({group.currency})
                      <input type="number" min="0.000001" max="1000000" step="0.000001" value={costBudgetInputs[key] ?? ""}
                        onChange={event=>setCostBudgetInputs(current=>({...current,[key]:event.target.value}))} disabled={busy} />
                    </label>
                    <label style={{ fontSize:12,display:"flex",alignItems:"center",gap:6 }}>
                      <input type="checkbox" checked={costBudgetEmailInputs[key] ?? group.emailAlertsEnabled}
                        onChange={event=>setCostBudgetEmailInputs(current=>({...current,[key]:event.target.checked}))} disabled={busy} />
                      Email me at my current account address when this threshold is reached
                    </label>
                    <Button size="sm" disabled={busy || currencyLimitToMicros(costBudgetInputs[key] ?? "")===null}
                      onClick={()=>void saveProviderCostBudget(group)}>Save threshold and alert settings</Button>
                    {group.limitProviderCostMicros!==null && <Button size="sm" variant="secondary" disabled={busy}
                      onClick={()=>void saveProviderCostBudget(group,true)}>Remove</Button>}
                  </div>
                </div>;
              })}
            </div>
          )}

          {dashboard.operations.some((operation) => operation.status === "uncertain") && (
            <p role="status">Some provider operations have an unknown outcome. Their credit holds remain reserved while reconciliation continues.</p>
          )}
        </>
      ) : null}
    </section>
  );
}
