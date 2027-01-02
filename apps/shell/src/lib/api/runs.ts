import { ApiError, readRequestId } from "../request";
import { API_URL, apiFetch } from "./core";
import type { SessionCredentials } from "./core";

// ── Interrupted runs ─────────────────────────────────────────────────────────
// A run that failed leaves a standing offer to CONTINUE it. Read from the server rather than
// held in the page, so the offer survives a refresh — the work is already done and paid for;
// losing the only way to pick it up because someone reloaded would be the real failure.

export interface InterruptedRun {
  run_id: string;
  goal: string;
  reason: string;
  /** How much the run had already completed before it stopped — what a Continue picks up from. */
  steps_completed: number;
  created_at: number;
  /** Classified server-side (@naelao/events classifyFailure) from the reason text. */
  failure_kind?: string;
  /** True when simply waiting is likely enough — the model allowance resetting, a rate window
   *  passing. Changes the card's advice from "continue" to "try again now". */
  clears_on_its_own?: boolean;
  /** What the error means, in words, since a raw provider string tells a person nothing. */
  explanation?: string;
}

export async function getInterruptedRun(
  spaceId: string,
  sessionId: string,
  session: SessionCredentials
): Promise<InterruptedRun | null> {
  const res = await apiFetch<{ interrupted: InterruptedRun | null }>(
    `/v1/spaces/${spaceId}/sessions/${sessionId}/agent/interrupted`,
    { session }
  );
  return res.interrupted ?? null;
}

/** Continue re-enters the loop under the original run's ledger key, so actions that already
 *  executed replay instead of running a second time. Dismiss just closes the offer. */
export async function resolveInterruptedRun(
  spaceId: string,
  sessionId: string,
  runId: string,
  action: "continue" | "dismiss",
  session: SessionCredentials
): Promise<{ continued: boolean; run_id?: string }> {
  return apiFetch<{ continued: boolean; run_id?: string }>(
    `/v1/spaces/${spaceId}/sessions/${sessionId}/agent/interrupted`,
    // The server answers with the continuation's id at once; allow a slow edge, never retry
    // (a duplicate continue is refused as "already handled" anyway).
    { method: "POST", body: JSON.stringify({ run_id: runId, action }), session, timeoutMs: 30_000, retries: 0 }
  );
}

export interface WebsiteConnection { id: string; name: string; project_id: string | null; start_url: string; origins: string[]; knowledge_path_prefixes: string[]; agent_ids: string[] }
export async function listWebsiteConnections(spaceId: string, session: SessionCredentials) {
  return (await apiFetch<{data:WebsiteConnection[]}>(`/v1/spaces/${encodeURIComponent(spaceId)}/website-connections`,{session})).data;
}
export async function createWebsiteConnection(spaceId: string, session: SessionCredentials, input: {name:string;start_url:string;project_id?:string;origins:string[];knowledge_path_prefixes:string[];agent_ids:string[]}) {
  return apiFetch<{id:string}>(`/v1/spaces/${encodeURIComponent(spaceId)}/website-connections`,{session,method:"POST",body:JSON.stringify(input)});
}
export async function disconnectWebsite(spaceId: string, session: SessionCredentials, id: string) {
  return apiFetch(`/v1/spaces/${encodeURIComponent(spaceId)}/website-connections?id=${encodeURIComponent(id)}`,{session,method:"DELETE"});
}
export async function websiteBrowser(spaceId: string, session: SessionCredentials, input: {id:string;session_id:string;operation:string;action?:unknown}) {
  return apiFetch<{result?: import("@naelao/agent-sdk").BrowserObservation;image_base64?:string}>(`/v1/spaces/${encodeURIComponent(spaceId)}/website-browser`,{session,method:"POST",body:JSON.stringify(input)});
}

export interface AssistantChannelSettings {preferences: import("@naelao/agent-sdk").AssistantChannelPreferences; overrides: import("@naelao/agent-sdk").AssistantChannelPatch; templateDefaults: import("@naelao/agent-sdk").AssistantChannelTemplateDefaults; emailProvisioning?:import("@naelao/agent-sdk").AssistantEmailProvisioning; emailProvisioningOverride?:import("@naelao/agent-sdk").AssistantEmailProvisioning|null}
export function assistantChannelsPath(spaceId:string,scope:{projectId?:string;projectDefaults?:boolean}={}) {const query=new URLSearchParams({...scope.projectId?{project_id:scope.projectId}:{},...scope.projectDefaults?{project_defaults:"true"}:{}});return `/v1/spaces/${encodeURIComponent(spaceId)}/assistant-channels?${query}`;}
export function getAssistantChannels(spaceId:string,session:SessionCredentials,scope:{projectId?:string;projectDefaults?:boolean}={}) {return apiFetch<AssistantChannelSettings>(assistantChannelsPath(spaceId,scope),{session});}
export function saveAssistantChannels(spaceId:string,session:SessionCredentials,body:{preferences?:import("@naelao/agent-sdk").AssistantChannelPatch;templateDefaults?:import("@naelao/agent-sdk").AssistantChannelTemplateDefaults;emailProvisioning?:import("@naelao/agent-sdk").AssistantEmailProvisioning},scope:{projectId?:string;projectDefaults?:boolean}={}) {return apiFetch<AssistantChannelSettings>(assistantChannelsPath(spaceId,scope),{session,method:"PATCH",body:JSON.stringify(body)});}

export type AssistantVoiceSettings = import("@naelao/agent-sdk").AssistantVoiceSettings;
export function assistantVoicePath(spaceId:string,projectId?:string) {const query=new URLSearchParams(projectId?{project_id:projectId}:{});return `/v1/spaces/${encodeURIComponent(spaceId)}/assistant-voice${query.size?`?${query}`:""}`;}
export function getAssistantVoice(spaceId:string,session:SessionCredentials,projectId?:string) {return apiFetch<AssistantVoiceSettings>(assistantVoicePath(spaceId,projectId),{session,cache:"no-store"});}
export function saveAssistantVoice(spaceId:string,session:SessionCredentials,preferences:Partial<import("@naelao/agent-sdk").AssistantVoicePreferences>,revision:number,projectId?:string) {return apiFetch<AssistantVoiceSettings>(assistantVoicePath(spaceId,projectId),{session,method:"PATCH",body:JSON.stringify({preferences,revision})});}

export interface AssistantMailbox {identity:{id:string;email_address:string|null;email_status:string;kind:string;provider:string}|null;preferences:import("@naelao/agent-sdk").AssistantChannelPreferences;autonomy?:{mode:"approve"|"standing";recipients:string[];dailySendLimit:number}}
export interface AssistantMailMessage {id:string;direction:string;channel:string;sender:string;recipient:string;subject:string;status:string;created_at:string}
export interface AssistantMailAttachment {id:string;filename:string;mimeType:string;sizeBytes:number}
export function assistantMailApi<T>(spaceId:string,session:SessionCredentials,input:{action?:string;projectId?:string;[key:string]:unknown},write=false){const{projectId,action,...body}=input;const query=new URLSearchParams({...projectId?{project_id:projectId}:{},...!write?{action:action??"identity",...Object.fromEntries(Object.entries(body).map(([k,v])=>[k,String(v??"")]))}:{}});return apiFetch<T>(`/v1/spaces/${encodeURIComponent(spaceId)}/assistant-communications?${query}`,{session,...write?{method:"POST",body:JSON.stringify({action,...body})}:{}});}
export async function assistantMailAttachment(spaceId:string,session:SessionCredentials,input:{messageId:string;attachmentId:string;projectId?:string}):Promise<Blob>{
  const query=new URLSearchParams({action:"attachment",id:input.messageId,attachment_id:input.attachmentId,...input.projectId?{project_id:input.projectId}:{}});
  const path=`/v1/spaces/${encodeURIComponent(spaceId)}/assistant-communications?${query}`;
  const headers=new Headers();
  if(session.sessionToken!=="cookie")headers.set("Authorization",`Bearer ${session.sessionToken}`);
  headers.set("x-naelao-end-user-id",session.endUserId);
  const response=await fetch(`${session.sessionToken==="cookie"?"/api/naelao":API_URL}${path}`,{headers,...session.sessionToken==="cookie"?{credentials:"include" as const}:{}});
  if(!response.ok){const error=await response.json().catch(()=>({})) as {message?:string;error?:string;error_code?:string;request_id?:string};throw new ApiError(error.message??error.error??`Request failed (${response.status})`,response.status,error.error_code,readRequestId(response,error));}
  return response.blob();
}

export interface ManagedServiceDashboard {
  planTier: string;
  generatedAt: string;
  higgsfieldByoEnabled: boolean;
  managedModels: Array<{ provider:string;serviceId:string;operation:string;modelId:string;region:string;priceVersion:string;
    creditsPerOperation:number;maxCreditsPerOperation:number;maxOutputTokens:number;maxOperationsPerPeriod:number|null;validUntil:string }>;
  capabilities: Array<{
    provider: string; serviceId: string; category: string; version: number; state: string; validUntil: string | null;
    operations: string[]; regions: string[]; accountModes: string[]; isolationModel: string;
    metering: Record<string, unknown>; configuredRegion: string | null;
    entitlements: Array<{ operation: string; region: string; priceVersion: string; creditsPerOperation:number|null;maxCreditsPerOperation: number;
      maxOperationsPerPeriod: number | null; validUntil: string; eligibleForConfiguredRegion: boolean }>;
    providerConfiguration: { ready: boolean };
  }>;
  accounts: Array<{ id: string; projectId:string|null; provider: string; serviceId: string; connectionMode: string; ownerType: string; ownerLinkId:string|null; agentPortLinkStatus:string|null;
    providerPayerType: string; agentPortFeePayerType: string | null; creditPayerType: string | null;
    region: string | null; assistantId: string | null; wakeEnabled: boolean; status: string; createdAt: string; updatedAt: string }>;
  operations: Array<{ id: string; accountId: string | null; provider: string; serviceId: string; operation: string;
    region: string | null; modelId: string | null; status: string; priceVersion: string | null;
    reservedCredits: number | null; errorCode: string | null; createdAt: string; updatedAt: string }>;
  usage30d: Array<{ provider: string; serviceId: string; heldCredits: number; settledCredits: number; operations: number }>;
  providerCosts30d: Array<{ provider: string; serviceId: string; usageKind: string; currency: string; providerCostMicros: number;
    receiptCount: number; provenance: "operator_imported" | "provider_api_observed" }>;
  decisionModelCosts30d: Array<{ provider: "openrouter"; modelId: string; currency: "USD"; providerCostMicros: number;
    receiptCount: number; evidenceSource: "openrouter_response" | "openrouter_generation_api" }>;
  providerCostBudgets30d: Array<{ provider: string; serviceId: string; provenance: "operator_imported" | "provider_api_observed";
    currency: string; limitProviderCostMicros: number; updatedAt: string; observedProviderCostMicros: number; thresholdReached: boolean;
    emailAlertsEnabled: boolean }>;
  providerCostAlerts: Array<{ id:string;provider:string;serviceId:string;provenance:"operator_imported"|"provider_api_observed";currency:string;
    observedProviderCostMicros:number;limitProviderCostMicros:number;windowStart:string;windowEnd:string;createdAt:string;
    pushDeliveryStatus:"pending"|"running"|"delivered"|"no_subscription"|"suppressed"|"ambiguous"|null;
    emailDeliveryStatus:"pending"|"running"|"provider_accepted"|"provider_rejected"|"ambiguous"|"suppressed"|"no_recipient"|null }>;
}

// ── Reviewed learnings (team memory a collaborator taught a bot, awaiting owner/manager review) ──

export interface LearningSuggestion {
  id: string;
  entity: string;
  relation: string;
  attribute: string;
  proposed_by: string;
  thread_id: string | null;
  status: "pending" | "approved" | "rejected";
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
}

/** Pending (default) or already-decided learnings. Throws ApiError 403 for non-managers. */
export async function listLearnings(spaceId: string, projectId: string, session: SessionCredentials, status: "pending" | "decided" = "pending"): Promise<LearningSuggestion[]> {
  const res = await apiFetch<{ data: LearningSuggestion[] }>(`/v1/spaces/${spaceId}/projects/${projectId}/learnings?status=${status}`, { session });
  return res.data ?? [];
}

export async function decideLearning(spaceId: string, projectId: string, suggestionId: string, decision: "approve" | "reject", session: SessionCredentials): Promise<{ id: string; status: string }> {
  return apiFetch(`/v1/spaces/${spaceId}/projects/${projectId}/learnings/${suggestionId}/${decision}`, { method: "POST", session });
}

export interface ScheduledJobNote {
  version: number; text: string; max: number;
  earlier: Array<{ version: number; text: string; author: "bot" | "person"; created_at: number }>;
}
const notePath = (spaceId: string, jobId: string) => `/v1/spaces/${spaceId}/scheduled-job-note?job_id=${encodeURIComponent(jobId)}`;
export const getScheduledJobNote = (spaceId: string, jobId: string, session: SessionCredentials) =>
  apiFetch<ScheduledJobNote>(notePath(spaceId, jobId), { session });
export const saveScheduledJobNote = (spaceId: string, jobId: string, session: SessionCredentials, text: string, version: number) =>
  apiFetch<ScheduledJobNote>(notePath(spaceId, jobId), { method: "PUT", body: JSON.stringify({ text, version }), session });

/** Recent fires for one job (migration 0071), newest first. */
