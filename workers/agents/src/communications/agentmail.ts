import { mintInternalToken, readBoundedRequestText, readBoundedResponseJson, upgradeInternalRequest } from "@naelao/http";
import { AgentPortServiceClient } from "@agentport/sdk";
import { verifyAgentPortEventWebhook } from "@agentport/sdk";
import type { AgentsEnv } from "../index.js";
import { ensureAgentPortAssistantIdentity, type CommunicationIdentity, type CommunicationScope, sealCommunication, openCommunication, validateAutonomy } from "./core.js";
import { markManagedServiceCreditsUncertain,releaseManagedServiceCredits,reserveManagedServiceCredits,settleManagedServiceCredits } from "./managed-service-billing.js";
import { requireManagedServiceCapability } from "./managed-service-capabilities.js";
import { ensureManagedServiceOwnerLink, ensureOrganizationPayerMandate, revokeOrganizationPayerMandate } from "./managed-service-ownership.js";
import { agentPortCaller,executionPipelineEnabled,runManagedExecution } from "./execution-pipeline.js";
import { loadAgentConfig } from "../script-engine/agent-config.js";
import { agentGrantIsRevoked,agentMailProviderEventAdapter,deadLetterProviderEvent,ingestProviderEvent,providerEventModuleEnabled,readAgentMailEvent } from "./provider-events/index.js";
import { createOfferingQuote,managedOfferingsEnabled,verifyOfferingQuote } from "./managed-quotes.js";
import { enrollManagedSubscription,managedSubscriptionsEnabled,resolveOfferingGraceDays,sweepManagedSubscriptions,type SubscriptionTypeHandler } from "./managed-subscriptions.js";

type AgentMailAccount={id:string;tenant_id:string;space_id:string;project_id:string|null;assistant_identity_id:string;agentport_agent_id:string;agentport_account_id:string|null;agentport_principal_id?:string|null;owner_link_id?:string|null;owner_user_id:string;mode:"naelao_managed"|"user_connected";pod_id:string|null;inbox_id:string;email_address:string;credential_ciphertext:string|null;credential_iv:string|null;provider_region?:"us"|"eu"|null;status:string;activated_at:string|null};
type ManagedServiceAccountState="provisioning"|"active"|"billing_hold"|"suspended"|"retirement_review_required"|"revoking"|"revoked"|"retired"|"failed"|"unknown";
const API="https://api.agentmail.to/v0";
const EU_API="https://api.agentmail.eu/v0";
const AGENTMAIL_TOOL_ACTIONS=new Set(["agentmail.inbox","agentmail.search","agentmail.threads","agentmail.read","agentmail.attachment",
  "agentmail.draft","agentmail.send","agentmail.reply","agentmail.reply_all","agentmail.forward"]);
function id(prefix:string){return `${prefix}_${crypto.randomUUID().replaceAll("-","")}`;}
async function stableClientId(value:string){const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value)));return `naelao_${[...bytes].map(x=>x.toString(16).padStart(2,"0")).join("")}`;}
async function recordManagedServiceAccount(env:AgentsEnv,account:AgentMailAccount,state?:ManagedServiceAccountState,capabilityVersion:number|null=null,region:string|null=null){
  const managed=account.mode==="naelao_managed";
  const lifecycle=state??(account.status==="active"?"active":account.status==="billing_hold"?"billing_hold":account.status==="suspended"?"suspended":account.status==="retirement_review_required"?"retirement_review_required":account.status==="retired"?"retired":account.status==="failed"?"failed":account.status==="provisioning"?"provisioning":"unknown");
  const at=new Date().toISOString();
  await env.PLATFORM_DB.prepare(`INSERT INTO managed_service_accounts(
    id,tenant_id,space_id,project_id,provider,service_id,capability_version,connection_mode,
    provider_resource_ref,provider_account_ref,agentport_principal_id,agentport_agent_id,agentport_account_id,credential_ref,
    owner_type,owner_id,provider_payer_type,provider_payer_id,credit_payer_type,credit_payer_id,owner_link_id,region,
    lifecycle_state,metadata_json,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET space_id=excluded.space_id,project_id=excluded.project_id,
      capability_version=COALESCE(excluded.capability_version,managed_service_accounts.capability_version),
      connection_mode=excluded.connection_mode,provider_resource_ref=excluded.provider_resource_ref,
      provider_account_ref=excluded.provider_account_ref,agentport_principal_id=COALESCE(excluded.agentport_principal_id,managed_service_accounts.agentport_principal_id),
      agentport_agent_id=excluded.agentport_agent_id,
      agentport_account_id=excluded.agentport_account_id,credential_ref=excluded.credential_ref,
      owner_type=excluded.owner_type,owner_id=excluded.owner_id,provider_payer_type=excluded.provider_payer_type,
      provider_payer_id=excluded.provider_payer_id,credit_payer_type=excluded.credit_payer_type,
      credit_payer_id=excluded.credit_payer_id,owner_link_id=COALESCE(excluded.owner_link_id,managed_service_accounts.owner_link_id),
      region=COALESCE(excluded.region,managed_service_accounts.region),lifecycle_state=excluded.lifecycle_state,
      metadata_json=excluded.metadata_json,updated_at=excluded.updated_at`)
    .bind(account.id,account.tenant_id,account.space_id,account.project_id,"agentmail","agentmail",capabilityVersion,account.mode,account.inbox_id,account.pod_id,
      account.agentport_principal_id??null,account.agentport_agent_id||null,account.agentport_account_id,account.id,
      managed?"organization":"user",managed?account.tenant_id:account.owner_user_id,
      managed?"platform":"user",managed?"naelao":account.owner_user_id,
      managed?"organization":null,managed?account.tenant_id:null,account.owner_link_id??null,region,lifecycle,JSON.stringify({mode:account.mode}),at,at).run();
}
function providerRegion(region?:string|null){
  const value=region??"us";
  if(value!=="us"&&value!=="eu")throw new Error("agentmail_provider_region_unsupported");
  return value;
}
async function provider(env:AgentsEnv,key:string,path:string,init:RequestInit={},region?:string|null){
  const selected=providerRegion(region);
  const base=selected==="eu"?(env.AGENTMAIL_API_BASE_URL_EU??EU_API):(env.AGENTMAIL_API_BASE_URL??API);
  const response=await fetch(`${base}${path}`,{...init,headers:{authorization:`Bearer ${key}`,accept:"application/json",...(init.body?{"content-type":"application/json"}:{}),...init.headers}});
  const payload=await readBoundedResponseJson<Record<string,unknown>>(response,2*1024*1024);
  if(!response.ok)throw new Error(`agentmail_provider_${response.status}`);
  return payload;
}
async function withTemporaryInboxKey<T>(env:AgentsEnv,parentKey:string,inboxId:string,region:string|null|undefined,
  permission:string,operation:(key:string)=>Promise<T>):Promise<T>{
  const expiresAtMs=Date.now()+120_000,expiresAt=new Date(expiresAtMs).toISOString();
  const path=`/inboxes/${encodeURIComponent(inboxId)}/api-keys`;
  const created=await provider(env,parentKey,path,{method:"POST",body:JSON.stringify({
    name:`naelao-operation-${crypto.randomUUID()}`,expires_at:expiresAt,permissions:{[permission]:true},
  })},region);
  const keyId=typeof created.api_key_id==="string"?created.api_key_id:"";
  const temporaryKey=typeof created.api_key==="string"?created.api_key:"";
  const returnedPermissions=created.permissions&&typeof created.permissions==="object"&&!Array.isArray(created.permissions)
    ?created.permissions as Record<string,unknown>:{};
  const actualExpiry=typeof created.expires_at==="string"?Date.parse(created.expires_at):NaN;
  try{
    if(!/^[A-Za-z0-9._:-]{1,200}$/.test(keyId)||temporaryKey.length<16||temporaryKey.length>4096
      ||created.inbox_id!==inboxId||!Number.isFinite(actualExpiry)||actualExpiry<=Date.now()||actualExpiry>expiresAtMs+5_000
      ||returnedPermissions[permission]!==true
      ||Object.entries(returnedPermissions).some(([name,value])=>value===true&&name!==permission))
      throw new Error("agentmail_temporary_credential_contract_invalid");
    return await operation(temporaryKey);
  }finally{
    if(keyId.length>0&&keyId.length<=200){
      const selected=providerRegion(region),base=selected==="eu"?(env.AGENTMAIL_API_BASE_URL_EU??EU_API):(env.AGENTMAIL_API_BASE_URL??API);
      let response:Response;
      try{
        response=await fetch(`${base}${path}/${encodeURIComponent(keyId)}`,{method:"DELETE",headers:{authorization:`Bearer ${parentKey}`,accept:"application/json"},signal:AbortSignal.timeout(5_000)});
      }catch{throw new Error("agentmail_temporary_credential_revoke_unconfirmed");}
      if(response.status!==204)throw new Error("agentmail_temporary_credential_revoke_unconfirmed");
    }
  }
}
async function agentPort(env:AgentsEnv,tenantId:string,path:string,method="GET",body?:unknown){
  const client=new AgentPortServiceClient({baseUrl:"https://agentport.internal/internal/agentport",headers:{"content-type":"application/json","x-agentport-tenant-id":tenantId,"x-agentport-actor-role":"client_system","x-agentport-actor-id":tenantId,"x-agentport-internal-token":await mintInternalToken(env.PLATFORM_SECRET,tenantId)},fetch:async(input,init)=>env.AGENTPORT_WORKER.fetch(await upgradeInternalRequest(new Request(input,init),env.PLATFORM_SECRET))});
  const response=await client.request(path,{method,...(body===undefined?{}:{body:JSON.stringify(body)})});
  const result=await readBoundedResponseJson<Record<string,unknown>>(response,64*1024);
  if(!response.ok&&response.status!==409)throw new Error(`agentport_${String(result.error_code??"request_failed")}`);
  return {response,result};
}
async function platformIdentity(env:AgentsEnv,scope:CommunicationScope,identity:CommunicationIdentity){
  const agentId=await ensureAgentPortAssistantIdentity(env,scope);
  const serviceId=`agentmail:${scope.tenantId}`;
  const manifest={id:serviceId,name:"AgentMail",type:"managed",accountModels:["agent_native","user_parent"],capabilities:["email.read","email.send","email.search","email.threads","email.attachments","channels"],events:["message.received"],connectionPurpose:"agent_resource",auth:{type:"api_key"},provisioning:{mode:"approval_required"}};
  await agentPort(env,scope.tenantId,"/services","POST",manifest).catch(error=>{if(!(error instanceof Error&&error.message.includes("service_registration_conflict")))throw error;});
  const response=await agentPort(env,scope.tenantId,`/agents/${encodeURIComponent(agentId)}/identity`);
  const registered=response.result.identity as {principal?:{id?:unknown}}|undefined;
  if(typeof registered?.principal?.id!=="string")throw new Error("agentport_principal_link_unavailable");
  return {agentId,serviceId,principalId:registered.principal.id};
}
export async function getAssistantAgentMailStatus(env:AgentsEnv,scope:CommunicationScope){
  const rows=await env.PLATFORM_DB.prepare(`SELECT a.id,a.mode,a.email_address,a.status,a.activated_at,a.next_billing_at,
      (SELECT COUNT(*) FROM assistant_agentmail_event_receipts e WHERE e.account_id=a.id AND e.status='queued') AS received_count,
      (SELECT COUNT(*) FROM assistant_agentmail_sends s WHERE s.connection_id=a.id AND s.status='sent') AS sent_count,
      (SELECT COUNT(*) FROM assistant_agentmail_sends s WHERE s.connection_id=a.id AND s.status='indeterminate') AS indeterminate_send_count,
      (SELECT MAX(value) FROM (SELECT MAX(e.created_at) AS value FROM assistant_agentmail_event_receipts e WHERE e.account_id=a.id AND e.status='queued' UNION ALL SELECT MAX(s.updated_at) AS value FROM assistant_agentmail_sends s WHERE s.connection_id=a.id AND s.status='sent')) AS last_activity_at
    FROM assistant_agentmail_accounts a WHERE tenant_id=? AND space_id=? AND project_id IS ?
      AND (a.mode='naelao_managed' OR a.owner_user_id=?) ORDER BY created_at DESC LIMIT 20`)
    .bind(scope.tenantId,scope.spaceId,scope.projectId??null,scope.userId)
    .all<{id:string;mode:string;email_address:string;status:string;activated_at:string|null;next_billing_at:string|null;received_count:number;sent_count:number;indeterminate_send_count:number;last_activity_at:string|null}>();
  const routes=await env.PLATFORM_DB.prepare(`SELECT account_id,naelao_agent_id FROM assistant_agentport_event_routes
    WHERE tenant_id=? AND space_id=? AND project_id IS ? AND status='active'`).bind(scope.tenantId,scope.spaceId,scope.projectId??null)
    .all<{account_id:string;naelao_agent_id:string}>();
  const assistantByAccount=new Map(routes.results.map(route=>[route.account_id,route.naelao_agent_id]));
  const latestOperation=await env.PLATFORM_DB.prepare(`SELECT o.status,o.error_code,o.updated_at FROM assistant_agentmail_operations o
    JOIN assistant_communication_identities i ON i.id=o.assistant_identity_id
    WHERE i.tenant_id=? AND i.space_id=? AND i.project_id IS ? AND o.operation='provision' ORDER BY o.updated_at DESC LIMIT 1`)
    .bind(scope.tenantId,scope.spaceId,scope.projectId??null).first<{status:string;error_code:string|null;updated_at:string}>();
  const managedOperation=await env.PLATFORM_DB.prepare(`SELECT o.status,o.error_code,o.updated_at FROM managed_service_operations o
    WHERE o.tenant_id=? AND o.space_id=? AND o.project_id IS ? AND o.provider='agentmail' AND o.operation_name='provision'
    ORDER BY o.updated_at DESC LIMIT 1`).bind(scope.tenantId,scope.spaceId,scope.projectId??null)
    .first<{status:string;error_code:string|null;updated_at:string}>();
  return {provider:"agentmail",connections:rows.results.map(row=>({id:row.id,mode:row.mode,address:row.email_address,status:row.status,activatedAt:row.activated_at,nextBillingAt:row.next_billing_at,
    assistantId:assistantByAccount.get(row.id)??null,
    receivedMessages:row.received_count,sentMessages:row.sent_count,indeterminateSends:row.indeterminate_send_count,
    deliveryReconciliationRequired:row.indeterminate_send_count>0,lastActivityAt:row.last_activity_at,
    activity30d:!!row.last_activity_at&&Date.parse(row.last_activity_at)>=Date.now()-30*86400_000?"active":"idle"})),
    ...(managedOperation?{lastManagedOperation:{status:managedOperation.status,errorCode:managedOperation.error_code,updatedAt:managedOperation.updated_at,reconciliationRequired:managedOperation.status==="uncertain"}}:{}),
    ...(latestOperation?.status==="held"?{lastProvisioningFailure:{errorCode:latestOperation.error_code,occurredAt:latestOperation.updated_at}}:{})};
}

/** Set an explicit owner-authorized subscription → provisioned Naelao assistant route. */
export async function setAgentPortEventAssistant(
  env:AgentsEnv,
  scope:CommunicationScope,
  connectionId:string,
  assistantId:string,
  wakeEnabled = true,
) {
  if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(connectionId)
    || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(assistantId) || typeof wakeEnabled !== "boolean")throw new Error("agentport_assistant_route_invalid");
  const account=await env.PLATFORM_DB.prepare(`SELECT id,tenant_id,space_id,project_id,owner_user_id,agentport_agent_id,agentport_account_id,
      agentport_subscription_id,status FROM assistant_agentmail_accounts
    WHERE id=? AND tenant_id=? AND space_id=? AND project_id IS ? AND owner_user_id=? LIMIT 1`)
    .bind(connectionId,scope.tenantId,scope.spaceId,scope.projectId??null,scope.userId)
    .first<{id:string;tenant_id:string;space_id:string;project_id:string|null;owner_user_id:string;agentport_agent_id:string;agentport_account_id:string|null;agentport_subscription_id:string|null;status:string}>();
  if(!account||account.status!=="active"||!account.agentport_account_id||!account.agentport_subscription_id)throw new Error("agentport_assistant_route_account_unavailable");
  if(assistantId!=="naelao-agent"&&(!env.SCRIPTS_R2||!(await loadAgentConfig(env.SCRIPTS_R2,scope.spaceId,assistantId))))throw new Error("naelao_assistant_not_provisioned");
  const current=await agentPort(env,scope.tenantId,`/events/subscriptions/${encodeURIComponent(account.agentport_subscription_id)}`);
  const subscription=current.result.subscription as {id?:unknown;agentId?:unknown;accountId?:unknown;serviceId?:unknown;status?:unknown}|undefined;
  const serviceId=`agentmail:${scope.tenantId}`;
  if(!subscription||subscription.id!==account.agentport_subscription_id||subscription.agentId!==account.agentport_agent_id
    ||subscription.accountId!==account.agentport_account_id||subscription.serviceId!==serviceId||subscription.status!=="active")
    throw new Error("agentport_assistant_route_subscription_unavailable");
  const at=new Date().toISOString();
  await env.PLATFORM_DB.prepare(`INSERT INTO assistant_agentport_event_routes(account_id,tenant_id,space_id,project_id,subscription_id,
      agentport_agent_id,agentport_account_id,service_id,naelao_agent_id,wake_enabled,route_revision,status,selected_by_user_id,created_at,updated_at,revoked_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,1,'active',?,?,?,NULL)
    ON CONFLICT(account_id) DO UPDATE SET subscription_id=excluded.subscription_id,agentport_agent_id=excluded.agentport_agent_id,
      agentport_account_id=excluded.agentport_account_id,service_id=excluded.service_id,naelao_agent_id=excluded.naelao_agent_id,
      route_revision=assistant_agentport_event_routes.route_revision + CASE WHEN assistant_agentport_event_routes.subscription_id IS NOT excluded.subscription_id
        OR assistant_agentport_event_routes.agentport_agent_id IS NOT excluded.agentport_agent_id
        OR assistant_agentport_event_routes.agentport_account_id IS NOT excluded.agentport_account_id
        OR assistant_agentport_event_routes.service_id IS NOT excluded.service_id
        OR assistant_agentport_event_routes.naelao_agent_id IS NOT excluded.naelao_agent_id
        OR assistant_agentport_event_routes.wake_enabled IS NOT excluded.wake_enabled THEN 1 ELSE 0 END,
      wake_enabled=excluded.wake_enabled,status='active',selected_by_user_id=excluded.selected_by_user_id,updated_at=excluded.updated_at,revoked_at=NULL
    WHERE assistant_agentport_event_routes.tenant_id=excluded.tenant_id AND assistant_agentport_event_routes.space_id=excluded.space_id
      AND assistant_agentport_event_routes.project_id IS excluded.project_id`)
    .bind(account.id,account.tenant_id,account.space_id,account.project_id,account.agentport_subscription_id,account.agentport_agent_id,
      account.agentport_account_id,serviceId,assistantId,wakeEnabled?1:0,scope.userId,at,at).run();
  const saved=await env.PLATFORM_DB.prepare(`SELECT naelao_agent_id,wake_enabled,route_revision FROM assistant_agentport_event_routes
    WHERE account_id=? AND tenant_id=? AND space_id=? AND project_id IS ? AND status='active'`)
    .bind(account.id,scope.tenantId,scope.spaceId,scope.projectId??null).first<{naelao_agent_id:string;wake_enabled:number;route_revision:number}>();
  if(saved?.naelao_agent_id!==assistantId||saved.wake_enabled!==(wakeEnabled?1:0))throw new Error("agentport_assistant_route_conflict");
  return {connectionId:account.id,assistantId,wakeEnabled:saved.wake_enabled===1,subscriptionVerified:true};
}

type AgentPortThreadRouteContext={account:{id:string;tenant_id:string;space_id:string;project_id:string|null;owner_user_id:string;
  agentport_agent_id:string;agentport_account_id:string;agentport_subscription_id:string;status:string};serviceId:string;channelId:string};
type AgentPortThreadRouteRow={thread_ref_sha256:string;naelao_agent_id:string;wake_enabled:number;route_revision:number;
  subscription_id:string;agentport_agent_id:string;agentport_account_id:string;service_id:string};

async function loadAgentPortThreadRouteContext(env:AgentsEnv,scope:CommunicationScope,connectionId:string):Promise<AgentPortThreadRouteContext>{
  if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(connectionId))throw new Error("agentport_thread_route_invalid");
  const account=await env.PLATFORM_DB.prepare(`SELECT id,tenant_id,space_id,project_id,owner_user_id,agentport_agent_id,agentport_account_id,
      agentport_subscription_id,status FROM assistant_agentmail_accounts
    WHERE id=? AND tenant_id=? AND space_id=? AND project_id IS ? AND owner_user_id=? LIMIT 1`)
    .bind(connectionId,scope.tenantId,scope.spaceId,scope.projectId??null,scope.userId)
    .first<AgentPortThreadRouteContext["account"]>();
  if(!account||account.status!=="active"||!account.agentport_agent_id||!account.agentport_account_id||!account.agentport_subscription_id)
    throw new Error("agentport_thread_route_account_unavailable");
  const serviceId=`agentmail:${scope.tenantId}`;
  const current=await agentPort(env,scope.tenantId,`/events/subscriptions/${encodeURIComponent(account.agentport_subscription_id)}`);
  const subscription=current.result.subscription as {id?:unknown;agentId?:unknown;accountId?:unknown;serviceId?:unknown;status?:unknown}|undefined;
  if(!subscription||subscription.id!==account.agentport_subscription_id||subscription.agentId!==account.agentport_agent_id
    ||subscription.accountId!==account.agentport_account_id||subscription.serviceId!==serviceId||subscription.status!=="active")
    throw new Error("agentport_thread_route_subscription_unavailable");
  const channels=await agentPort(env,scope.tenantId,`/channels?agentId=${encodeURIComponent(account.agentport_agent_id)}`);
  const channel=(channels.result.channels as Array<Record<string,unknown>>|undefined)?.find(row=>(row.account_id??row.accountId)===account.agentport_account_id
    &&(row.service_id??row.serviceId)===serviceId);
  if(typeof channel?.id!=="string")throw new Error("agentport_thread_route_channel_unavailable");
  return {account,serviceId,channelId:channel.id};
}

/** Lists bounded conversation routing metadata. Provider thread IDs and all conversation
 * participants/content stay inside this service and are represented to the owner by a hash. */
export async function getAgentPortThreadAssistantRoutes(env:AgentsEnv,scope:CommunicationScope,connectionId:string){
  const context=await loadAgentPortThreadRouteContext(env,scope,connectionId);
  const response=await agentPort(env,scope.tenantId,`/channels/${encodeURIComponent(context.channelId)}/threads?agentId=${encodeURIComponent(context.account.agentport_agent_id)}`);
  const providerThreads=response.result.threads;
  if(!Array.isArray(providerThreads))throw new Error("agentport_thread_list_invalid");
  const saved=await env.PLATFORM_DB.prepare(`SELECT thread_ref_sha256,naelao_agent_id,wake_enabled,route_revision,subscription_id,
      agentport_agent_id,agentport_account_id,service_id FROM assistant_agentport_thread_event_routes
    WHERE tenant_id=? AND space_id=? AND project_id IS ? AND account_id=? AND status='active'`)
    .bind(scope.tenantId,scope.spaceId,scope.projectId??null,context.account.id).all<AgentPortThreadRouteRow>();
  const byThread=new Map(saved.results.filter(row=>row.subscription_id===context.account.agentport_subscription_id
    &&row.agentport_agent_id===context.account.agentport_agent_id&&row.agentport_account_id===context.account.agentport_account_id
    &&row.service_id===context.serviceId).map(row=>[row.thread_ref_sha256,row]));
  const threads=(await Promise.all(providerThreads.slice(0,100).map(async(raw:unknown)=>{
    if(!raw||typeof raw!=="object")return [];
    const thread=raw as Record<string,unknown>,providerThreadId=thread.provider_thread_id??thread.providerThreadId;
    if(typeof providerThreadId!=="string"||providerThreadId.length===0||providerThreadId.length>512)return [];
    const threadKey=await hashString(providerThreadId),route=byThread.get(threadKey);
    const activity=thread.last_message_at??thread.lastMessageAt,created=thread.created_at??thread.createdAt;
    const safeDate=(value:unknown)=>typeof value==="string"&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
    return [{threadKey,lastActivityAt:safeDate(activity),createdAt:safeDate(created),assistantId:route?.naelao_agent_id??null,
      wakeEnabled:route?route.wake_enabled===1:null,routeRevision:route?.route_revision??null}];
  }))).flat();
  return {connectionId:context.account.id,threads,truncated:providerThreads.length>=100};
}

/** Sets an owner-authorized per-conversation override. A null assistant retires the override
 * and resumes the account-level route. The raw provider thread reference is never persisted here. */
export async function setAgentPortThreadAssistant(env:AgentsEnv,scope:CommunicationScope,connectionId:string,threadKey:string,
  assistantId:string|null,wakeEnabled=true){
  if(!/^[a-f0-9]{64}$/.test(threadKey)||typeof wakeEnabled!=="boolean"
    ||(assistantId!==null&&!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(assistantId)))throw new Error("agentport_thread_route_invalid");
  const context=await loadAgentPortThreadRouteContext(env,scope,connectionId);
  const response=await agentPort(env,scope.tenantId,`/channels/${encodeURIComponent(context.channelId)}/threads?agentId=${encodeURIComponent(context.account.agentport_agent_id)}`);
  const providerThreads=response.result.threads;
  if(!Array.isArray(providerThreads))throw new Error("agentport_thread_list_invalid");
  let threadExists=false;
  for(const raw of providerThreads.slice(0,100)){
    if(!raw||typeof raw!=="object")continue;
    const thread=raw as Record<string,unknown>,providerThreadId=thread.provider_thread_id??thread.providerThreadId;
    if(typeof providerThreadId==="string"&&providerThreadId.length<=512&&await hashString(providerThreadId)===threadKey){threadExists=true;break;}
  }
  if(!threadExists)throw new Error("agentport_thread_route_thread_unavailable");
  const at=new Date().toISOString(),account=context.account;
  if(assistantId===null){
    await env.PLATFORM_DB.prepare(`UPDATE assistant_agentport_thread_event_routes SET status='revoked',route_revision=route_revision+1,
        selected_by_user_id=?,updated_at=?,revoked_at=? WHERE tenant_id=? AND space_id=? AND project_id IS ? AND account_id=?
        AND thread_ref_sha256=? AND status='active'`).bind(scope.userId,at,at,scope.tenantId,scope.spaceId,scope.projectId??null,account.id,threadKey).run();
    return {connectionId:account.id,threadKey,assistantId:null,wakeEnabled:null,usesAccountDefault:true};
  }
  if(assistantId!=="naelao-agent"&&(!env.SCRIPTS_R2||!(await loadAgentConfig(env.SCRIPTS_R2,scope.spaceId,assistantId))))
    throw new Error("naelao_assistant_not_provisioned");
  await env.PLATFORM_DB.prepare(`INSERT INTO assistant_agentport_thread_event_routes(account_id,tenant_id,space_id,project_id,thread_ref_sha256,
      subscription_id,agentport_agent_id,agentport_account_id,service_id,naelao_agent_id,wake_enabled,route_revision,status,
      selected_by_user_id,created_at,updated_at,revoked_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,1,'active',?,?,?,NULL)
    ON CONFLICT(account_id,thread_ref_sha256) DO UPDATE SET subscription_id=excluded.subscription_id,
      agentport_agent_id=excluded.agentport_agent_id,agentport_account_id=excluded.agentport_account_id,service_id=excluded.service_id,
      naelao_agent_id=excluded.naelao_agent_id,
      route_revision=assistant_agentport_thread_event_routes.route_revision+CASE WHEN assistant_agentport_thread_event_routes.subscription_id IS NOT excluded.subscription_id
        OR assistant_agentport_thread_event_routes.agentport_agent_id IS NOT excluded.agentport_agent_id
        OR assistant_agentport_thread_event_routes.agentport_account_id IS NOT excluded.agentport_account_id
        OR assistant_agentport_thread_event_routes.service_id IS NOT excluded.service_id
        OR assistant_agentport_thread_event_routes.naelao_agent_id IS NOT excluded.naelao_agent_id
        OR assistant_agentport_thread_event_routes.wake_enabled IS NOT excluded.wake_enabled
        OR assistant_agentport_thread_event_routes.status IS NOT 'active' THEN 1 ELSE 0 END,
      wake_enabled=excluded.wake_enabled,status='active',selected_by_user_id=excluded.selected_by_user_id,
      updated_at=excluded.updated_at,revoked_at=NULL
    WHERE assistant_agentport_thread_event_routes.tenant_id=excluded.tenant_id AND assistant_agentport_thread_event_routes.space_id=excluded.space_id
      AND assistant_agentport_thread_event_routes.project_id IS excluded.project_id`)
    .bind(account.id,scope.tenantId,scope.spaceId,scope.projectId??null,threadKey,account.agentport_subscription_id,account.agentport_agent_id,
      account.agentport_account_id,context.serviceId,assistantId,wakeEnabled?1:0,scope.userId,at,at).run();
  const saved=await env.PLATFORM_DB.prepare(`SELECT naelao_agent_id,wake_enabled,route_revision FROM assistant_agentport_thread_event_routes
    WHERE account_id=? AND tenant_id=? AND space_id=? AND project_id IS ? AND thread_ref_sha256=? AND status='active'`)
    .bind(account.id,scope.tenantId,scope.spaceId,scope.projectId??null,threadKey)
    .first<{naelao_agent_id:string;wake_enabled:number;route_revision:number}>();
  if(saved?.naelao_agent_id!==assistantId||saved.wake_enabled!==(wakeEnabled?1:0))throw new Error("agentport_thread_route_conflict");
  return {connectionId:account.id,threadKey,assistantId,wakeEnabled:saved.wake_enabled===1,routeRevision:saved.route_revision,usesAccountDefault:false};
}
async function linkAgentPort(env:AgentsEnv,scope:CommunicationScope,identity:CommunicationIdentity,account:AgentMailAccount,providerOwner:{type:"individual"|"organization";id:string},activateLocal=true){
  const {agentId,serviceId,principalId:agentPrincipalId}=await platformIdentity(env,scope,identity);
  let ownerPrincipalId=agentPrincipalId;
  if(providerOwner.type==="individual"){
    const principalRecordId=`prn_user_${(await stableClientId(`${scope.tenantId}:${providerOwner.id}`)).slice(7)}`;
    const principalResponse=await agentPort(env,scope.tenantId,"/principals","POST",{id:principalRecordId,externalId:providerOwner.id,organizationName:"Naelao"});
    const principal=principalResponse.result.principal as {id?:unknown}|undefined;
    if(typeof principal?.id!=="string")throw new Error("agentport_owner_principal_unavailable");
    ownerPrincipalId=principal.id;
  }
  const ownerType=providerOwner.type==="organization"?"organization":"user";
  const ownerLinkId=await ensureManagedServiceOwnerLink(env,scope,{ownerType,ownerId:providerOwner.id,principalId:ownerPrincipalId,consentSource:account.mode==="naelao_managed"?"agentmail_managed_provision":"agentmail_user_connect"});
  const {result}=await agentPort(env,scope.tenantId,"/accounts","POST",{serviceId,accountModel:"agent_native",ownerType:providerOwner.type,ownerId:providerOwner.id,externalAccountId:account.inbox_id,credentialRef:account.id,metadata:{provider:"agentmail",connectionMode:account.mode}});
  const created=result.account as {id?:string;status?:string}|undefined;
  if(!created?.id)throw new Error("agentport_account_link_unavailable");
  if(created.status==="pending")await agentPort(env,scope.tenantId,`/accounts/${encodeURIComponent(created.id)}/activate`,"POST",{});
  else if(created.status==="revoked")await agentPort(env,scope.tenantId,`/accounts/${encodeURIComponent(created.id)}/reactivate`,"POST",{});
  const grants=["email.read","email.send","email.search","email.threads","email.attachments","channels.manage","messages.read","messages.send"];
  await agentPort(env,scope.tenantId,`/accounts/${encodeURIComponent(created.id)}/grants`,"POST",{agentId,grantedBy:providerOwner.id,permissions:grants});
  account.agentport_agent_id=agentId;account.agentport_account_id=created.id;
  account.agentport_principal_id=ownerPrincipalId;account.owner_link_id=ownerLinkId;
  await env.PLATFORM_DB.prepare(`UPDATE assistant_agentmail_accounts SET agentport_agent_id=?,agentport_account_id=?,status=CASE WHEN ? THEN 'active' ELSE status END,updated_at=? WHERE id=?`)
    .bind(agentId,created.id,activateLocal?1:0,new Date().toISOString(),account.id).run();
  await recordManagedServiceAccount(env,account,activateLocal?"active":"provisioning",null,account.provider_region??env.AGENTMAIL_REGION??null);
  const rows=await agentPort(env,scope.tenantId,`/channels?agentId=${encodeURIComponent(agentId)}`);
  let channel=(rows.result.channels as Array<Record<string,unknown>>|undefined)?.find(x=>x.account_id===created.id);
  if(!channel){const response=await agentPort(env,scope.tenantId,"/channels","POST",{serviceId,accountId:created.id,agentId,providerChannelId:account.inbox_id,displayName:account.email_address});channel=response.result.channel as Record<string,unknown>|undefined;}
  if(!channel?.id)throw new Error("agentport_channel_link_unavailable");
  const providerKey=await providerKeyFor(env,identity,account);
  if(!env.AGENTMAIL_WEBHOOK_URL||!env.AGENTPORT_EVENT_RECEIVER_URL)throw new Error("agentmail_event_delivery_not_configured");
  let webhookId="",webhookSecret="";
  const webhookStored=await env.PLATFORM_DB.prepare("SELECT agentmail_webhook_id,agentmail_webhook_secret_ciphertext,agentmail_webhook_secret_iv FROM assistant_agentmail_accounts WHERE id=?")
    .bind(account.id).first<{agentmail_webhook_id:string|null;agentmail_webhook_secret_ciphertext:string|null;agentmail_webhook_secret_iv:string|null}>();
  if(webhookStored?.agentmail_webhook_id&&webhookStored.agentmail_webhook_secret_ciphertext&&webhookStored.agentmail_webhook_secret_iv){
    webhookId=webhookStored.agentmail_webhook_id;
  }else{
    const hookUrl=`${env.AGENTMAIL_WEBHOOK_URL.replace(/\/$/,"")}/${encodeURIComponent(account.id)}`;
    const client=await stableClientId(`naelao:agentmail-webhook:${account.id}`);let created:Record<string,unknown>;
    try{created=await provider(env,providerKey,`/inboxes/${encodeURIComponent(account.inbox_id)}/webhooks`,{method:"POST",body:JSON.stringify({url:hookUrl,event_types:["message.received"],client_id:client})},account.provider_region);}
    catch(error){
      if(!(error instanceof Error&&error.message.endsWith("_409")))throw error;
      const list=await provider(env,providerKey,`/inboxes/${encodeURIComponent(account.inbox_id)}/webhooks`,{},account.provider_region);
      const existing=(list.webhooks as Array<Record<string,unknown>>|undefined)?.find(item=>item.client_id===client);
      if(!existing||typeof existing.webhook_id!=="string")throw new Error("agentmail_webhook_reconciliation_required");
      created=await provider(env,providerKey,`/inboxes/${encodeURIComponent(account.inbox_id)}/webhooks/${encodeURIComponent(existing.webhook_id)}`,{},account.provider_region);
    }
    webhookId=typeof created.webhook_id==="string"?created.webhook_id:"";webhookSecret=typeof created.secret==="string"?created.secret:"";
    if(!webhookId||!webhookSecret)throw new Error("agentmail_webhook_response_invalid");
    const encrypted=await sealCommunication(env,identity,account.id,{secret:webhookSecret});
    await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_accounts SET agentmail_webhook_id=?,agentmail_webhook_secret_ciphertext=?,agentmail_webhook_secret_iv=?,updated_at=? WHERE id=?")
      .bind(webhookId,encrypted.ciphertext,encrypted.iv,new Date().toISOString(),account.id).run();
  }
  const apWebhookUrl=`${env.AGENTPORT_EVENT_RECEIVER_URL.replace(/\/$/,"")}/${encodeURIComponent(account.id)}`;
  const subscription=await agentPort(env,scope.tenantId,"/events/subscriptions","POST",{agentId,serviceId,accountId:created.id,eventType:"message.received",deliveryMode:"webhook",consumerGroup:`naelao:${account.id}`,routing:{webhookUrl:apWebhookUrl}});
  const apSub=subscription.result.subscription as {id?:string}|undefined;const apSecret=typeof subscription.result.webhookSecret==="string"?subscription.result.webhookSecret:"";
  if(!apSub?.id||!apSecret)throw new Error("agentport_event_subscription_unavailable");
  const encryptedAP=await sealCommunication(env,identity,account.id,{secret:apSecret});
  await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_accounts SET agentport_subscription_id=?,agentport_webhook_secret_ciphertext=?,agentport_webhook_secret_iv=?,updated_at=? WHERE id=?")
    .bind(apSub.id,encryptedAP.ciphertext,encryptedAP.iv,new Date().toISOString(),account.id).run();
  return {agentId,serviceId,accountId:created.id,channelId:String(channel.id)};
}
/** Repair the owner-authorized AgentPort representation for an already active inbox.
 * All provider-side identities use stable resource IDs, grants are upserts, and subscription
 * creation uses the stable per-connection consumer group, so an uncertain retry is safe. */
export async function syncAgentPortAgentMail(
  env:AgentsEnv,
  scope:CommunicationScope,
  connectionId:string,
  requestId:string,
) {
  if(!/^[A-Za-z0-9._:-]{1,160}$/.test(connectionId)||!/^[A-Za-z0-9._:-]{1,160}$/.test(requestId))
    throw new Error("agentport_sync_invalid_request");
  const account=await env.PLATFORM_DB.prepare(`SELECT * FROM assistant_agentmail_accounts
    WHERE id=? AND tenant_id=? AND space_id=? AND project_id IS ? AND owner_user_id=? AND status='active' LIMIT 1`)
    .bind(connectionId,scope.tenantId,scope.spaceId,scope.projectId??null,scope.userId).first<AgentMailAccount>();
  if(!account)throw new Error("agentport_sync_account_not_found");
  const identity=await env.PLATFORM_DB.prepare(`SELECT * FROM assistant_communication_identities
    WHERE id=? AND tenant_id=? AND space_id=? AND project_id IS ? AND owner_user_id=? AND status='active'`)
    .bind(account.assistant_identity_id,scope.tenantId,scope.spaceId,scope.projectId??null,scope.userId).first<CommunicationIdentity>();
  if(!identity)throw new Error("agentport_sync_identity_unavailable");
  const request={connectionId,requestId,ownerUserId:scope.userId,projectId:scope.projectId??null};
  const requestHash=await hashString(JSON.stringify(request));
  const idempotencyKey=`agentport-sync:${await stableClientId(`${scope.spaceId}:${scope.projectId??"space"}:${connectionId}:${requestId}`)}`;
  const operationId=await stableClientId(`naelao:${scope.tenantId}:${idempotencyKey}`);
  const at=new Date().toISOString();
  await env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO managed_service_operations(
    operation_id,tenant_id,space_id,project_id,account_id,provider,service_id,operation_name,idempotency_key,request_sha256,
    status,request_json,created_at,updated_at)
    VALUES(?,?,?,?,?,'agentmail','agentmail','agentport_sync',?,?,'pending',?,?,?)`)
    .bind(operationId,scope.tenantId,scope.spaceId,scope.projectId??null,connectionId,idempotencyKey,requestHash,JSON.stringify(request),at,at).run();
  let operation=await env.PLATFORM_DB.prepare(`SELECT request_sha256,status,lease_until FROM managed_service_operations
    WHERE operation_id=? AND tenant_id=?`).bind(operationId,scope.tenantId)
    .first<{request_sha256:string;status:string;lease_until:string|null}>();
  if(!operation||operation.request_sha256!==requestHash)throw new Error("agentport_sync_operation_conflict");
  if(operation.status==="complete")return {synced:true,connectionId,agentportAccountId:account.agentport_account_id,deduplicated:true};
  const leaseUntil=new Date(Date.now()+120_000).toISOString();
  const claimed=await env.PLATFORM_DB.prepare(`UPDATE managed_service_operations SET status='running',lease_until=?,error_code=NULL,updated_at=?
    WHERE operation_id=? AND tenant_id=? AND status IN ('pending','held','uncertain')`)
    .bind(leaseUntil,at,operationId,scope.tenantId).run();
  if(!claimed.meta.changes){
    if(operation.status==="running"&&operation.lease_until&&Date.parse(operation.lease_until)>Date.now())
      return {synced:false,pending:true,connectionId};
    const recovered=await env.PLATFORM_DB.prepare(`UPDATE managed_service_operations SET status='running',lease_until=?,error_code=NULL,updated_at=?
      WHERE operation_id=? AND tenant_id=? AND status='running' AND (lease_until IS NULL OR lease_until<=?)`)
      .bind(leaseUntil,at,operationId,scope.tenantId,at).run();
    if(!recovered.meta.changes)return {synced:false,pending:true,connectionId};
  }
  try{
    const linked=await linkAgentPort(env,scope,identity,account,
      account.mode==="naelao_managed"?{type:"organization",id:scope.tenantId}:{type:"individual",id:scope.userId},true);
    await env.PLATFORM_DB.prepare(`UPDATE managed_service_operations SET status='complete',lease_until=NULL,error_code=NULL,
      provider_operation_ref=?,result_ref=?,updated_at=? WHERE operation_id=? AND tenant_id=? AND status='running'`)
      .bind(linked.accountId,linked.channelId,new Date().toISOString(),operationId,scope.tenantId).run();
    return {synced:true,connectionId,agentportAccountId:linked.accountId,agentportChannelId:linked.channelId,deduplicated:false};
  }catch(error){
    const code=error instanceof Error&&/^[a-z][a-z0-9_:-]{1,100}$/.test(error.message)?error.message:"agentport_sync_failed";
    await env.PLATFORM_DB.prepare(`UPDATE managed_service_operations SET status='uncertain',lease_until=NULL,error_code=?,
      next_reconcile_at=?,updated_at=? WHERE operation_id=? AND tenant_id=? AND status='running'`)
      .bind(code,new Date(Date.now()+5*60_000).toISOString(),new Date().toISOString(),operationId,scope.tenantId).run();
    throw error;
  }
}
/** Return an existing connection's owner identity without provisioning any AgentPort resources.
 * The sync route uses this to reject foreign connection IDs before ensureIdentity can create
 * the caller's default AgentPort assistant as a side effect. */
export async function getAgentPortSyncIdentity(
  env:AgentsEnv,
  scope:CommunicationScope,
  connectionId:string,
):Promise<CommunicationIdentity|null>{
  return env.PLATFORM_DB.prepare(`SELECT i.* FROM assistant_agentmail_accounts a
    JOIN assistant_communication_identities i ON i.id=a.assistant_identity_id
    WHERE a.id=? AND a.tenant_id=? AND a.space_id=? AND a.project_id IS ? AND a.owner_user_id=? AND a.status='active'
      AND i.tenant_id=? AND i.space_id=? AND i.project_id IS ? AND i.owner_user_id=? AND i.status='active' LIMIT 1`)
    .bind(connectionId,scope.tenantId,scope.spaceId,scope.projectId??null,scope.userId,
      scope.tenantId,scope.spaceId,scope.projectId??null,scope.userId).first<CommunicationIdentity>();
}
async function providerKeyFor(env:AgentsEnv,identity:CommunicationIdentity,account:AgentMailAccount){
  if(account.mode==="naelao_managed")return env.AGENTMAIL_API_KEY??"";
  if(!account.credential_ciphertext||!account.credential_iv)throw new Error("agentmail_credential_unavailable");
  return String((await openCommunication(env,identity,account.id,{ciphertext:account.credential_ciphertext,iv:account.credential_iv,algorithm:"aes-256-gcm"})).apiKey??"");
}
type AgentMailSendPolicy=ReturnType<typeof validateAutonomy>&{approvalRequired?:boolean};
/** `allowApproval` (MS-45 pipeline only): a non-standing policy returns `approvalRequired` instead of refusing, and the allowlist is replaced by the approver's decision on the exact payload. */
async function assertAgentMailOperationAuthority(env:AgentsEnv,scope:CommunicationScope,account:AgentMailAccount,sendArgs?:Record<string,unknown>,allowApproval=false):Promise<AgentMailSendPolicy|null>{
  const current=await env.PLATFORM_DB.prepare(`SELECT a.status AS account_status,i.status AS identity_status,i.autonomy_json
    FROM assistant_agentmail_accounts a JOIN assistant_communication_identities i ON i.id=a.assistant_identity_id
      AND i.tenant_id=? AND i.space_id=? AND i.project_id IS ? AND i.owner_user_id=?
    WHERE a.id=? AND a.tenant_id=? AND a.space_id=? AND a.project_id IS ? AND a.assistant_identity_id=?
      AND a.owner_user_id=? AND a.status='active' AND i.status='active' LIMIT 1`)
    .bind(scope.tenantId,scope.spaceId,scope.projectId??null,scope.userId,account.id,scope.tenantId,scope.spaceId,
      scope.projectId??null,account.assistant_identity_id,scope.userId)
    .first<{account_status:string;identity_status:string;autonomy_json:string}>();
  if(!current)throw new Error("agentmail_account_not_connected");
  if(sendArgs){
    const policy=validateAutonomy(JSON.parse(current.autonomy_json));
    const needsApproval=policy.mode!=="standing";
    if(needsApproval&&!allowApproval)throw new Error("communication_approval_required");
    const recipients=[...normalizeRecipients(sendArgs.to),...normalizeRecipients(sendArgs.cc),...normalizeRecipients(sendArgs.bcc)];
    // Every supplied entry must parse as an address; normalizeRecipients drops malformed entries, which must not shrink the checked set.
    const suppliedCount=[sendArgs.to,sendArgs.cc,sendArgs.bcc].flatMap(value=>Array.isArray(value)?value:[value]).filter(value=>value!==undefined&&value!==null).length;
    if(!recipients.length||recipients.length!==suppliedCount||(!needsApproval&&recipients.some(recipient=>!policy.recipients.includes(recipient))))
      throw new Error("communication_recipient_not_approved");
    return needsApproval?{...policy,approvalRequired:true}:policy;
  }
  return null;
}
type AgentMailUsagePoint={timestamp:string;value:number};
function latestAgentMailUsagePoint(payload:Record<string,unknown>,name:string):AgentMailUsagePoint{
  const source=payload[name];
  if(!Array.isArray(source)||source.length===0)throw new Error("agentmail_usage_metric_unavailable");
  const points=source.map((entry)=>{
    if(!entry||typeof entry!=="object"||Array.isArray(entry))throw new Error("agentmail_usage_response_invalid");
    const point=entry as Record<string,unknown>;
    if(typeof point.timestamp!=="string"||!Number.isFinite(Date.parse(point.timestamp))
      ||!Number.isSafeInteger(point.value)||Number(point.value)<0)throw new Error("agentmail_usage_response_invalid");
    return {timestamp:new Date(point.timestamp).toISOString(),value:Number(point.value)};
  }).sort((a,b)=>Date.parse(b.timestamp)-Date.parse(a.timestamp));
  return points[0]!;
}

/** Read and retain only the documented inbox quantity totals. AgentMail exposes no monetary cost here. */
export async function readAgentMailUsage(env:AgentsEnv,scope:CommunicationScope,connectionId:string){
  if(!/^[A-Za-z0-9._:-]{1,160}$/.test(connectionId))throw new Error("agentmail_usage_invalid_connection");
  const account=await env.PLATFORM_DB.prepare(`SELECT * FROM assistant_agentmail_accounts
    WHERE id=? AND tenant_id=? AND space_id=? AND project_id IS ? AND owner_user_id=? AND status='active' LIMIT 1`)
    .bind(connectionId,scope.tenantId,scope.spaceId,scope.projectId??null,scope.userId).first<AgentMailAccount>();
  if(!account)throw new Error("agentmail_usage_account_not_found");
  const identity=await env.PLATFORM_DB.prepare(`SELECT * FROM assistant_communication_identities
    WHERE id=? AND tenant_id=? AND space_id=? AND project_id IS ? AND owner_user_id=? AND status='active' LIMIT 1`)
    .bind(account.assistant_identity_id,scope.tenantId,scope.spaceId,scope.projectId??null,scope.userId).first<CommunicationIdentity>();
  if(!identity)throw new Error("agentmail_usage_identity_unavailable");
  const key=await providerKeyFor(env,identity,account);
  if(!key)throw new Error("agentmail_usage_credentials_unavailable");
  const query=new URLSearchParams({period:"86400",limit:"1",descending:"true"});
  const response=await provider(env,key,`/inboxes/${encodeURIComponent(account.inbox_id)}/metrics/usage?${query}`,{signal:AbortSignal.timeout(10_000)},account.provider_region);
  const storage=latestAgentMailUsagePoint(response,"storage_bytes");
  const messages=latestAgentMailUsagePoint(response,"message_count");
  const threads=latestAgentMailUsagePoint(response,"thread_count");
  const pointAt=[storage.timestamp,messages.timestamp,threads.timestamp].sort().at(-1)!;
  const usage={storageBytes:storage.value,messageCount:messages.value,threadCount:threads.value};
  const current=await env.PLATFORM_DB.prepare(`SELECT status,credential_ciphertext,credential_iv FROM assistant_agentmail_accounts
    WHERE id=? AND tenant_id=? AND space_id=? AND project_id IS ? AND owner_user_id=? LIMIT 1`)
    .bind(connectionId,scope.tenantId,scope.spaceId,scope.projectId??null,scope.userId)
    .first<{status:string;credential_ciphertext:string|null;credential_iv:string|null}>();
  if(!current||current.status!=="active")throw new Error("agentmail_usage_connection_revoked");
  if(current.credential_ciphertext!==account.credential_ciphertext||current.credential_iv!==account.credential_iv)
    throw new Error("agentmail_usage_connection_changed");
  const connectionHash=await hashString(connectionId);
  const evidenceHash=await hashString(JSON.stringify([pointAt,usage]));
  const id=`amu_${await hashString(`${scope.tenantId}\0${connectionHash}\0${pointAt}\0${evidenceHash}`)}`;
  const observedAt=new Date().toISOString();
  const saved=await env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO managed_service_agentmail_usage_snapshots(
      id,tenant_id,space_id,project_id,owner_user_id,connection_ref_sha256,point_at,storage_bytes,message_count,thread_count,
      evidence_sha256,source_api,observed_at)
    VALUES(?,?,?,?,?,?,?,?,?,? ,?,'agentmail.inbox.metrics.usage',?)`)
    .bind(id,scope.tenantId,scope.spaceId,scope.projectId??null,scope.userId,connectionHash,pointAt,usage.storageBytes,
      usage.messageCount,usage.threadCount,evidenceHash,observedAt).run();
  return {connectionId,scope:"agentmail_inbox",region:providerRegion(account.provider_region),usage,pointAt,observedAt,sourceApi:"agentmail.inbox.metrics.usage",
    provenance:"provider_api_observed",inserted:saved.meta.changes===1,replayed:saved.meta.changes!==1,
    notice:"These are cumulative provider usage quantities, not monetary costs or Naelao credit charges."};
}
async function ensurePod(env:AgentsEnv,tenantId:string,region:string){
  const existing=await env.PLATFORM_DB.prepare("SELECT pod_id FROM assistant_agentmail_pods WHERE tenant_id=? AND status='active'").bind(tenantId).first<{pod_id:string}>();
  if(existing)return existing.pod_id;
  if(!env.AGENTMAIL_API_KEY)throw new Error("agentmail_managed_provisioning_not_configured");
  const client=await stableClientId(`naelao:customer-pod:${tenantId}`);
  let pod:Record<string,unknown>;
  try{pod=await provider(env,env.AGENTMAIL_API_KEY,"/pods",{method:"POST",body:JSON.stringify({name:`Naelao customer ${tenantId.slice(0,12)}`,client_id:client})},region);}
  catch(error){
    // A timeout after provider creation is reconciled by the same provider idempotency key.
    if(!(error instanceof Error&&error.message.startsWith("agentmail_provider_409")))throw error;
    const list=await provider(env,env.AGENTMAIL_API_KEY,`/pods?client_id=${encodeURIComponent(client)}`,{},region);
    const items=(list.pods as Array<Record<string,unknown>>|undefined)??[];pod=items.find(item=>item.client_id===client)??{};
  }
  const podId=typeof pod.pod_id==="string"?pod.pod_id:"";
  if(!podId)throw new Error("agentmail_pod_reconciliation_required");
  const now=new Date().toISOString();
  await env.PLATFORM_DB.prepare("INSERT INTO assistant_agentmail_pods(tenant_id,pod_id,status,created_at,updated_at) VALUES(?,?,'active',?,?) ON CONFLICT(tenant_id) DO UPDATE SET pod_id=excluded.pod_id,status='active',updated_at=excluded.updated_at")
    .bind(tenantId,podId,now,now).run();
  return podId;
}
async function findManagedPod(env:AgentsEnv,tenantId:string,region:string){
  const existing=await env.PLATFORM_DB.prepare("SELECT pod_id FROM assistant_agentmail_pods WHERE tenant_id=? AND status='active'").bind(tenantId).first<{pod_id:string}>();
  if(existing)return existing.pod_id;
  if(!env.AGENTMAIL_API_KEY)return null;
  const client=await stableClientId(`naelao:customer-pod:${tenantId}`);
  const list=await provider(env,env.AGENTMAIL_API_KEY,`/pods?client_id=${encodeURIComponent(client)}`,{},region);
  const pods=(list.pods as Array<Record<string,unknown>>|undefined)??[];
  const found=pods.find(item=>item.client_id===client);
  const podId=typeof found?.pod_id==="string"?found.pod_id:"";
  if(!podId)return null;
  const at=new Date().toISOString();
  await env.PLATFORM_DB.prepare("INSERT INTO assistant_agentmail_pods(tenant_id,pod_id,status,created_at,updated_at) VALUES(?,?,'active',?,?) ON CONFLICT(tenant_id) DO UPDATE SET pod_id=excluded.pod_id,status='active',updated_at=excluded.updated_at")
    .bind(tenantId,podId,at,at).run();
  return podId;
}
async function findManagedInbox(env:AgentsEnv,key:string,podId:string,clientId:string,region:string){
  let pageToken:string|undefined;
  for(let page=0;page<20;page++){
    const query=new URLSearchParams({limit:"100"});if(pageToken)query.set("page_token",pageToken);
    const response=await provider(env,key,`/pods/${encodeURIComponent(podId)}/inboxes?${query}`,{},region);
    const entries=(response.inboxes as Array<Record<string,unknown>>|undefined)??[];
    const found=entries.find(item=>item.client_id===clientId);
    if(found){
      if(typeof found.inbox_id!=="string"||typeof found.email!=="string"||found.pod_id!==podId)throw new Error("agentmail_inbox_reconciliation_invalid");
      return {inbox_id:found.inbox_id,email:found.email,pod_id:podId};
    }
    pageToken=typeof response.next_page_token==="string"&&response.next_page_token?response.next_page_token:undefined;
    if(!pageToken)return null;
  }
  throw new Error("agentmail_inbox_reconciliation_incomplete");
}
async function deferManagedOperationReconciliation(env:AgentsEnv,operationId:string,tenantId:string,errorCode:string){
  const prior=await env.PLATFORM_DB.prepare("SELECT reconcile_attempts FROM managed_service_operations WHERE operation_id=? AND tenant_id=? AND status IN ('running','uncertain')")
    .bind(operationId,tenantId).first<{reconcile_attempts:number}>();
  if(!prior)return;
  const at=new Date(),attempts=(prior.reconcile_attempts??0)+1;
  const delayMs=Math.min(24*60*60_000,5*60_000*2**Math.min(attempts-1,8));
  await env.PLATFORM_DB.prepare(`UPDATE managed_service_operations SET status='uncertain',lease_until=NULL,error_code=?,
    reconcile_attempts=?,last_reconciled_at=?,next_reconcile_at=?,updated_at=?
    WHERE operation_id=? AND tenant_id=? AND status IN ('running','uncertain')`)
    .bind(errorCode,attempts,at.toISOString(),new Date(at.getTime()+delayMs).toISOString(),at.toISOString(),operationId,tenantId).run();
}
type ManagedAgentMailPrice={planTier:string;capabilityVersion:number;priceVersion:string;credits:number;maxCredits:number;maxOperationsPerPeriod:number|null};
async function resolveManagedAgentMailPrice(env:AgentsEnv,scope:CommunicationScope,operation:"provision"|"renew"|"send",region:string,now=new Date()):Promise<ManagedAgentMailPrice>{
  const org=await env.PLATFORM_DB.prepare("SELECT plan_tier FROM orgs WHERE id=? AND status='active'").bind(scope.tenantId).first<{plan_tier:string}>();
  if(!org)throw new Error("managed_service_tenant_unavailable");
  const entitlement=await env.PLATFORM_DB.prepare(`SELECT e.capability_version,e.price_version,e.credits_per_operation,e.max_credits_per_operation,e.max_operations_per_period
    FROM managed_service_plan_entitlements e JOIN managed_service_capability_versions c
      ON c.provider=e.provider AND c.service_id=e.service_id AND c.version=e.capability_version
    WHERE e.plan_tier=? AND e.provider='agentmail' AND e.service_id='agentmail' AND e.operation_name=? AND e.region=?
      AND e.status='active' AND e.verified_by IS NOT NULL AND e.verified_at IS NOT NULL AND e.valid_until>?
      AND e.credits_per_operation IS NOT NULL AND e.credits_per_operation>0 AND e.credits_per_operation<=e.max_credits_per_operation
      AND c.status='verified' AND c.valid_until>? AND c.version=(SELECT MAX(latest.version) FROM managed_service_capability_versions latest
        WHERE latest.provider=c.provider AND latest.service_id=c.service_id)
      AND EXISTS(SELECT 1 FROM json_each(c.operations_json) WHERE value=e.operation_name)
      AND EXISTS(SELECT 1 FROM json_each(c.regions_json) WHERE value=e.region)
      AND EXISTS(SELECT 1 FROM json_each(c.account_modes_json) WHERE value='naelao_managed') LIMIT 1`)
    .bind(org.plan_tier,operation,region,now.toISOString(),now.toISOString())
    .first<{capability_version:number;price_version:string;credits_per_operation:number|null;max_credits_per_operation:number;max_operations_per_period:number|null}>();
  if(!entitlement)throw new Error("managed_service_price_unconfigured");
  return {planTier:org.plan_tier,capabilityVersion:entitlement.capability_version,priceVersion:entitlement.price_version,
    credits:entitlement.credits_per_operation!,maxCredits:entitlement.max_credits_per_operation,maxOperationsPerPeriod:entitlement.max_operations_per_period};
}
async function resolveOptionalAgentMailRenewalPrice(env:AgentsEnv,scope:CommunicationScope,region:string,now=new Date()){
  try{return await resolveManagedAgentMailPrice(env,scope,"renew",region,now);}
  catch(error){if(error instanceof Error&&error.message==="managed_service_price_unconfigured")return null;throw error;}
}
export async function createManagedAgentMailQuote(env:AgentsEnv,scope:CommunicationScope,identity:CommunicationIdentity,input:{displayName?:string},now=new Date()){
  const {agentId}=await platformIdentity(env,scope,identity);
  const capability=await requireManagedServiceCapability(env.PLATFORM_DB,{provider:"agentmail",serviceId:"agentmail",operation:"provision",connectionMode:"naelao_managed",...(env.AGENTMAIL_REGION?{region:env.AGENTMAIL_REGION}:{})});
  const region=env.AGENTMAIL_REGION;if(!region)throw new Error("managed_service_region_not_verified");providerRegion(region);
  const display=input.displayName??"Naelao Assistant";
  if(display.length<1||display.length>120||/[\u0000-\u001f\u007f]/.test(display))throw new Error("agentmail_display_name_invalid");
  const price=await resolveManagedAgentMailPrice(env,scope,"provision",region,now);
  if(price.capabilityVersion!==capability.version)throw new Error("managed_service_capability_changed");
  const inboxClient=await stableClientId(`naelao:managed-inbox:${scope.tenantId}:${agentId}`);
  const requestSpec={tenantId:scope.tenantId,spaceId:scope.spaceId,projectId:scope.projectId??null,agentId,domain:env.AGENTMAIL_DEFAULT_DOMAIN??"",display,capabilityVersion:capability.version,region};
  const requestSha256=await hashString(JSON.stringify(requestSpec));
  const quoteId=`msq_${crypto.randomUUID().replaceAll("-","")}`;
  const expiresAt=new Date(now.getTime()+180_000).toISOString();
  const renewal=await resolveOptionalAgentMailRenewalPrice(env,scope,region,now);
  const maxCreditsPerPeriod=Math.min(10_000_000,Math.max(price.maxCredits,renewal?.maxCredits??price.maxCredits)*2);
  if(managedOfferingsEnabled(env)){
    // MS-37: the generic offering-driven creator stores the same fields Billing validates; only the extra offering columns differ.
    const generic=await createOfferingQuote(env,{scope:{tenantId:scope.tenantId,spaceId:scope.spaceId,projectId:scope.projectId??null,userId:scope.userId},
      planTier:price.planTier,provider:"agentmail",serviceId:"agentmail",operationName:"provision",region,
      configuration:{domain:env.AGENTMAIL_DEFAULT_DOMAIN??"",display},requestSha256,
      priceOverride:{credits:price.credits,priceVersion:price.priceVersion,capabilityVersion:price.capabilityVersion},
      renewal:renewal?{credits:renewal.credits,priceVersion:renewal.priceVersion,capabilityVersion:renewal.capabilityVersion,maxCreditsPerOperation:renewal.maxCredits}:null,
      ttlMs:180_000,now});
    return {quoteId:generic.quoteId,provider:"agentmail",serviceId:"agentmail",operationName:"provision",region,credits:price.credits,creditUnit:"naelao_credit",
      priceVersion:price.priceVersion,maxCreditsPerOperation:price.maxCredits,renewalCredits:renewal?.credits??null,
      renewalPriceVersion:renewal?.priceVersion??null,renewalMaxCreditsPerOperation:renewal?.maxCredits??null,
      maxCreditsPerPeriod,autoRenewAvailable:!!renewal,status:"quoted" as const,expiresAt:generic.expiresAt,
      offeringId:generic.offeringId,components:generic.components,mandatoryComponents:generic.mandatoryComponents,minMonthlyCredits:generic.minMonthlyCredits};
  }
  await env.PLATFORM_DB.prepare(`INSERT INTO managed_service_operation_quotes(
    quote_id,tenant_id,space_id,project_id,requester_user_id,plan_tier,provider,service_id,operation_name,region,
    capability_version,price_version,credits,request_sha256,renewal_credits,renewal_price_version,renewal_capability_version,
    renewal_max_credits_per_operation,status,expires_at,created_at)
    VALUES(?,?,?,?,?,?,'agentmail','agentmail','provision',?,?,?,?,?,?,?,?,?,'quoted',?,?)`)
    .bind(quoteId,scope.tenantId,scope.spaceId,scope.projectId??null,scope.userId,price.planTier,region,price.capabilityVersion,
      price.priceVersion,price.credits,requestSha256,renewal?.credits??null,renewal?.priceVersion??null,renewal?.capabilityVersion??null,
      renewal?.maxCredits??null,expiresAt,now.toISOString()).run();
  return {quoteId,provider:"agentmail",serviceId:"agentmail",operationName:"provision",region,credits:price.credits,creditUnit:"naelao_credit",
    priceVersion:price.priceVersion,maxCreditsPerOperation:price.maxCredits,renewalCredits:renewal?.credits??null,
    renewalPriceVersion:renewal?.priceVersion??null,renewalMaxCreditsPerOperation:renewal?.maxCredits??null,
    maxCreditsPerPeriod,
    autoRenewAvailable:!!renewal,status:"quoted" as const,expiresAt};
}
export async function provisionManagedAgentMail(env:AgentsEnv,scope:CommunicationScope,identity:CommunicationIdentity,displayName?:string,quoteId?:string){
  if(!env.AGENTMAIL_API_KEY||!env.AGENTMAIL_DEFAULT_DOMAIN)throw new Error("agentmail_managed_provisioning_not_configured");
  if(!env.AGENTMAIL_WEBHOOK_URL||!env.AGENTPORT_EVENT_RECEIVER_URL)throw new Error("agentmail_event_delivery_not_configured");
  const {agentId}=await platformIdentity(env,scope,identity);
  const found=await env.PLATFORM_DB.prepare("SELECT * FROM assistant_agentmail_accounts WHERE tenant_id=? AND agentport_agent_id=? AND mode='naelao_managed' AND status IN ('active','provisioning','billing_hold') ORDER BY created_at LIMIT 1").bind(scope.tenantId,agentId).first<AgentMailAccount>();
  if(found?.status==="active"){
    if((found as AgentMailAccount&{retire_after?:string|null}).retire_after)await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_accounts SET retire_after=NULL,status='active',updated_at=? WHERE id=? AND status='active'").bind(new Date().toISOString(),found.id).run();
    await recordManagedServiceAccount(env,found,"active");
    return {connectionId:found.id,address:found.email_address,status:found.status,agentportAgentId:agentId};
  }
  if(found&&["provisioning","billing_hold"].includes(found.status))
    return {connectionId:found.id,address:found.email_address,status:found.status,pending:true,agentportAgentId:agentId};
  const region=env.AGENTMAIL_REGION;if(!region)throw new Error("managed_service_region_not_verified");
  providerRegion(region);
  if(!quoteId||!/^msq_[A-Fa-f0-9]{32}$/.test(quoteId)){
    await requireManagedServiceCapability(env.PLATFORM_DB,{provider:"agentmail",serviceId:"agentmail",operation:"provision",connectionMode:"naelao_managed",region});
    throw new Error("managed_service_quote_required");
  }
  const opId=await stableClientId(`naelao:email-provision:${scope.tenantId}:${agentId}`);const now=Date.now();const timestamp=new Date(now).toISOString();
  const inboxClient=await stableClientId(`naelao:managed-inbox:${scope.tenantId}:${agentId}`);
  const display=displayName??"Naelao Assistant";
  if(display.length<1||display.length>120||/[\u0000-\u001f\u007f]/.test(display))throw new Error("agentmail_display_name_invalid");
  const quote=await env.PLATFORM_DB.prepare(`SELECT tenant_id,space_id,project_id,requester_user_id,plan_tier,provider,service_id,operation_name,
      region,capability_version,price_version,credits,request_sha256,renewal_credits,renewal_price_version,renewal_capability_version,
      renewal_max_credits_per_operation,status,operation_id,expires_at,${managedOfferingsEnabled(env)?"offering_id":"NULL AS offering_id"}
    FROM managed_service_operation_quotes WHERE quote_id=?`).bind(quoteId)
    .first<{tenant_id:string;space_id:string;project_id:string|null;requester_user_id:string;plan_tier:string;provider:string;service_id:string;operation_name:string;
      region:string;capability_version:number;price_version:string;credits:number;request_sha256:string|null;renewal_credits:number|null;renewal_price_version:string|null;
      renewal_capability_version:number|null;renewal_max_credits_per_operation:number|null;status:string;operation_id:string|null;expires_at:string;offering_id:string|null}>();
  const acceptedOperationQuote=quote?.status==="consumed"&&quote.operation_id===opId;
  const capability=await requireManagedServiceCapability(env.PLATFORM_DB,{provider:"agentmail",serviceId:"agentmail",operation:"provision",
    connectionMode:"naelao_managed",...(acceptedOperationQuote?{version:quote.capability_version}:{}),region});
  let price:ManagedAgentMailPrice;
  let renewalPrice:ManagedAgentMailPrice|null;
  if(acceptedOperationQuote){
    if(quote.capability_version!==capability.version)throw new Error("managed_service_capability_changed");
    price={planTier:quote.plan_tier,capabilityVersion:quote.capability_version,priceVersion:quote.price_version,credits:quote.credits,
      maxCredits:Math.max(quote.credits,quote.renewal_max_credits_per_operation??quote.credits),maxOperationsPerPeriod:null};
    renewalPrice=quote.renewal_credits!==null&&quote.renewal_price_version!==null&&quote.renewal_capability_version!==null
      ?{planTier:quote.plan_tier,capabilityVersion:quote.renewal_capability_version,priceVersion:quote.renewal_price_version,
        credits:quote.renewal_credits,maxCredits:quote.renewal_max_credits_per_operation??quote.renewal_credits,maxOperationsPerPeriod:null}
      :null;
  }else{
    price=await resolveManagedAgentMailPrice(env,scope,"provision",region);
    if(price.capabilityVersion!==capability.version)throw new Error("managed_service_capability_changed");
    renewalPrice=await resolveOptionalAgentMailRenewalPrice(env,scope,region);
  }
  const requestSpec={tenantId:scope.tenantId,spaceId:scope.spaceId,projectId:scope.projectId??null,agentId,domain:env.AGENTMAIL_DEFAULT_DOMAIN,display,capabilityVersion:capability.version,region};
  const requestHash=await hashString(JSON.stringify(requestSpec));
  if(!quote||quote.tenant_id!==scope.tenantId||quote.space_id!==scope.spaceId||quote.project_id!==(scope.projectId??null)
    ||quote.requester_user_id!==scope.userId||quote.plan_tier!==price.planTier||quote.provider!=="agentmail"||quote.service_id!=="agentmail"
    ||quote.operation_name!=="provision"||quote.region!==region||quote.capability_version!==capability.version||quote.price_version!==price.priceVersion
    ||quote.credits!==price.credits||quote.request_sha256!==requestHash
    ||quote.renewal_credits!==(renewalPrice?.credits??null)||quote.renewal_price_version!==(renewalPrice?.priceVersion??null)
    ||quote.renewal_capability_version!==(renewalPrice?.capabilityVersion??null)
    ||quote.renewal_max_credits_per_operation!==(renewalPrice?.maxCredits??null))throw new Error("managed_service_quote_terms_conflict");
  const priorOperation=await env.PLATFORM_DB.prepare("SELECT operation_id,quote_id,status FROM managed_service_operations WHERE operation_id=? AND tenant_id=?")
    .bind(opId,scope.tenantId).first<{operation_id:string;quote_id:string|null;status:string}>();
  if(priorOperation&&priorOperation.quote_id!==quoteId)throw new Error("managed_service_operation_conflict");
  if(quote.status==="consumed"&&quote.operation_id!==opId)throw new Error("managed_service_quote_already_used");
  if(quote.status==="quoted"&&Date.parse(quote.expires_at)<=now)throw new Error("managed_service_quote_expired");
  if(quote.status==="quoted"&&managedOfferingsEnabled(env)&&quote.offering_id){
    // MS-41 (MR-COM-8): an offering-bound quote must still match tenant, offering, region, display/domain and price before anything is consumed.
    const verified=await verifyOfferingQuote(env,quoteId,{tenantId:scope.tenantId,offeringId:quote.offering_id,region,
      configuration:{domain:env.AGENTMAIL_DEFAULT_DOMAIN??"",display},priceVersion:price.priceVersion,now:new Date(now)});
    if(!verified.ok)throw new Error(`managed_service_${verified.error_code}`);
  }
  const mandateScope:CommunicationScope={...scope,role:"product_end_user"};
  const mandateId=await ensureOrganizationPayerMandate(env,mandateScope,{mandateKey:`agentmail:${agentId}`,provider:"agentmail",serviceId:"agentmail",
    maxCreditsPerOperation:Math.max(price.maxCredits,renewalPrice?.maxCredits??price.maxCredits),
    maxCreditsPerPeriod:Math.min(10_000_000,Math.max(price.maxCredits,renewalPrice?.maxCredits??price.maxCredits)*2),
    periodDays:30,allowRenewal:!!renewalPrice,agentPortAgentId:agentId});
  await env.PLATFORM_DB.batch([
    env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO managed_service_operations(
      operation_id,tenant_id,space_id,project_id,provider,service_id,capability_version,operation_name,region,idempotency_key,
      request_sha256,request_json,status,quote_id,price_version,reserved_credits,created_at,updated_at)
      VALUES(?,?,?,?,'agentmail','agentmail',?,'provision',?,?,?,?, 'pending',?,?,?, ?,?)`)
      .bind(opId,scope.tenantId,scope.spaceId,scope.projectId??null,capability.version,region,opId,requestHash,JSON.stringify(requestSpec),quoteId,price.priceVersion,price.credits,timestamp,timestamp),
    env.PLATFORM_DB.prepare(`UPDATE managed_service_operation_quotes SET status='consumed',operation_id=?,consumed_at=?
      WHERE quote_id=? AND status='quoted' AND expires_at>? AND request_sha256=? AND tenant_id=? AND space_id=? AND project_id IS ?
        AND requester_user_id=? AND plan_tier=? AND provider='agentmail' AND service_id='agentmail' AND operation_name='provision'
        AND region=? AND capability_version=? AND price_version=? AND credits=? AND EXISTS(
          SELECT 1 FROM managed_service_operations WHERE operation_id=? AND tenant_id=? AND quote_id=? AND request_sha256=?)`)
      .bind(opId,timestamp,quoteId,timestamp,requestHash,scope.tenantId,scope.spaceId,scope.projectId??null,scope.userId,price.planTier,
        region,capability.version,price.priceVersion,price.credits,opId,scope.tenantId,quoteId,requestHash),
  ]);
  const consumedQuote=await env.PLATFORM_DB.prepare("SELECT status,operation_id FROM managed_service_operation_quotes WHERE quote_id=? AND tenant_id=?")
    .bind(quoteId,scope.tenantId).first<{status:string;operation_id:string|null}>();
  if(consumedQuote?.status!=="consumed"||consumedQuote.operation_id!==opId)throw new Error("managed_service_quote_already_used");
  let registryOperation=await env.PLATFORM_DB.prepare("SELECT request_sha256,quote_id,status,lease_until,reconcile_attempts FROM managed_service_operations WHERE operation_id=? AND tenant_id=?")
    .bind(opId,scope.tenantId).first<{request_sha256:string;quote_id:string|null;status:string;lease_until:string|null;reconcile_attempts:number}>();
  if(!registryOperation||registryOperation.request_sha256!==requestHash||registryOperation.quote_id!==quoteId)throw new Error("managed_service_operation_conflict");
  if(registryOperation.status==="running"){
    if(registryOperation.lease_until&&Date.parse(registryOperation.lease_until)>now)return {status:"provisioning",pending:true,agentportAgentId:agentId};
      await env.PLATFORM_DB.prepare("UPDATE managed_service_operations SET status='uncertain',lease_until=NULL,error_code='operation_lease_expired',next_reconcile_at=?,updated_at=? WHERE operation_id=? AND tenant_id=? AND status='running'")
      .bind(new Date(now+5*60_000).toISOString(),timestamp,opId,scope.tenantId).run();
    registryOperation={...registryOperation,status:"uncertain",lease_until:null};
  }
  const reconcileExistingEffect=registryOperation.status==="uncertain";
  if(registryOperation.status==="complete")return {status:"unknown",pending:true,reconciliationRequired:true,agentportAgentId:agentId};
  if(["failed","cancelled"].includes(registryOperation.status))throw new Error("managed_service_operation_closed");
  await env.PLATFORM_DB.prepare("INSERT OR IGNORE INTO assistant_agentmail_operations(operation_id,tenant_id,assistant_identity_id,operation,status,created_at,updated_at) VALUES(?,?,?,'provision','pending',?,?)")
    .bind(opId,scope.tenantId,identity.id,timestamp,timestamp).run();
  const claimed=await env.PLATFORM_DB.prepare(`UPDATE assistant_agentmail_operations SET status='running',attempt=attempt+1,lease_until=?,updated_at=? WHERE operation_id=? AND ((status IN ('pending','held') AND (lease_until IS NULL OR lease_until<=?)) OR (status='running' AND lease_until<=?))`)
    .bind(new Date(now+120_000).toISOString(),timestamp,opId,timestamp,timestamp).run();
  if(!claimed.meta.changes)return {status:"provisioning",pending:true,agentportAgentId:agentId};
  let recoveredInbox:{inbox_id:string;email:string;pod_id:string}|null=null;
  if(reconcileExistingEffect){
    try{
      const podId=await findManagedPod(env,scope.tenantId,region);
      recoveredInbox=podId?await findManagedInbox(env,env.AGENTMAIL_API_KEY, podId,inboxClient,region):null;
    }catch{
      await deferManagedOperationReconciliation(env,opId,scope.tenantId,"agentmail_inbox_reconciliation_unavailable");
      await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_operations SET status='held',lease_until=NULL,updated_at=? WHERE operation_id=? AND status='running'").bind(new Date().toISOString(),opId).run();
      return {status:"uncertain",pending:true,reconciliationRequired:true,agentportAgentId:agentId};
    }
    if(!recoveredInbox){
      await deferManagedOperationReconciliation(env,opId,scope.tenantId,"agentmail_inbox_not_yet_visible");
      await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_operations SET status='held',lease_until=NULL,updated_at=? WHERE operation_id=? AND status='running'").bind(new Date().toISOString(),opId).run();
      return {status:"uncertain",pending:true,reconciliationRequired:true,agentportAgentId:agentId};
    }
  }
  const operationStarted=await env.PLATFORM_DB.prepare(`UPDATE managed_service_operations SET status='running',lease_until=?,error_code=NULL,
    last_reconciled_at=CASE WHEN status='uncertain' THEN ? ELSE last_reconciled_at END,next_reconcile_at=NULL,updated_at=?
    WHERE operation_id=? AND tenant_id=? AND status ${reconcileExistingEffect?"='uncertain'":"IN ('pending','held')"}`)
    .bind(new Date(now+120_000).toISOString(),timestamp,timestamp,opId,scope.tenantId).run();
  if(!operationStarted.meta.changes){
    await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_operations SET status='held',lease_until=NULL,updated_at=? WHERE operation_id=? AND status='running'").bind(timestamp,opId).run();
    return {status:"provisioning",pending:true,agentportAgentId:agentId};
  }
  const workflowId=`agentmail_rent_${opId}`;const scopeForBilling:CommunicationScope={...scope,role:"product_end_user"};
  let reserved=false,providerDispatched=false;
  try{
    await reserveManagedServiceCredits(env,scopeForBilling,{reservationId:workflowId,operationId:opId,provider:"agentmail",serviceId:"agentmail",operationName:"provision",region,credits:price.credits,priceVersion:price.priceVersion,quoteId,agentPortAgentId:agentId,payerMandateId:mandateId,enforceProjectSpend:true});reserved=true;
    await env.PLATFORM_DB.prepare("UPDATE managed_service_operations SET reservation_id=?,reserved_credits=?,price_version=?,updated_at=? WHERE operation_id=? AND tenant_id=? AND status='running'")
      .bind(workflowId,price.credits,price.priceVersion,new Date().toISOString(),opId,scope.tenantId).run();
    await markManagedServiceCreditsUncertain(env,scopeForBilling,workflowId);
    providerDispatched=true;
    let podId=recoveredInbox?.pod_id??"";
    let inbox:Record<string,unknown>|null=recoveredInbox;
    if(!inbox){
      podId=await ensurePod(env,scope.tenantId,region);
      inbox=await provider(env,env.AGENTMAIL_API_KEY!,`/pods/${encodeURIComponent(podId)}/inboxes`,{method:"POST",body:JSON.stringify({domain:env.AGENTMAIL_DEFAULT_DOMAIN,display_name:display,client_id:inboxClient,metadata:{naelao_agent_id:agentId}})},region);
    }
    const inboxId=typeof inbox.inbox_id==="string"?inbox.inbox_id:"",address=typeof inbox.email==="string"?inbox.email:"";
    if(!inboxId||!address)throw new Error("agentmail_inbox_response_invalid");
    const connectionId=id("amc");
    await env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO assistant_agentmail_accounts(id,tenant_id,space_id,project_id,assistant_identity_id,agentport_agent_id,owner_user_id,mode,pod_id,inbox_id,email_address,status,activated_at,next_billing_at,created_at,updated_at,provider_region)
      VALUES(?,?,?,?,?,?,?,'naelao_managed',?,?,?,'provisioning',NULL,NULL,?,?,?)`).bind(connectionId,scope.tenantId,scope.spaceId,scope.projectId??null,identity.id,agentId,scope.userId,podId,inboxId,address,timestamp,timestamp,region).run();
    const account=await env.PLATFORM_DB.prepare("SELECT * FROM assistant_agentmail_accounts WHERE tenant_id=? AND agentport_agent_id=? AND inbox_id=? ORDER BY created_at LIMIT 1").bind(scope.tenantId,agentId,inboxId).first<AgentMailAccount>();
    if(!account)throw new Error("agentmail_connection_store_unavailable");
    const link=await linkAgentPort(env,scope,identity,account,{type:"organization",id:scope.tenantId},false);
    await settleManagedServiceCredits(env,scopeForBilling,workflowId,price.credits);
    const activatedAt=new Date(now).toISOString();const next=addMonthlyAnniversary(activatedAt);
    await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_accounts SET status='active',activated_at=?,next_billing_at=?,retire_after=?,last_error=NULL,updated_at=? WHERE id=?")
      .bind(activatedAt,next,renewalPrice?null:next,activatedAt,account.id).run();
    await recordManagedServiceAccount(env,{...account,status:"active"},"active",capability.version,region);
    await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_operations SET status='complete',result_ref=?,lease_until=NULL,error_code=NULL,updated_at=? WHERE operation_id=? AND status='running'")
      .bind(account.id,activatedAt,opId).run();
    await env.PLATFORM_DB.prepare(`UPDATE managed_service_operations SET account_id=?,status='complete',lease_until=NULL,
      provider_operation_ref=?,result_ref=?,error_code=NULL,reconcile_attempts=reconcile_attempts+CASE WHEN ? THEN 1 ELSE 0 END,
      next_reconcile_at=NULL,updated_at=? WHERE operation_id=? AND tenant_id=? AND status='running'`)
      .bind(account.id,account.inbox_id,account.id,reconcileExistingEffect?1:0,activatedAt,opId,scope.tenantId).run();
    return {connectionId:account.id,address,status:"active",priceCredits:price.credits,priceVersion:price.priceVersion,
      renewalCredits:renewalPrice?.credits??null,renewalPriceVersion:renewalPrice?.priceVersion??null,autoRenew:!!renewalPrice,...link};
  }catch(error){
    if(reserved&&!providerDispatched)await releaseManagedServiceCredits(env,scopeForBilling,workflowId,"no_effect").catch(()=>undefined);
    const code=error instanceof Error&&/^[a-z][a-z0-9_:-]{1,100}$/.test(error.message)?error.message:"agentmail_provisioning_failed";
    await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_operations SET status='held',lease_until=NULL,error_code=?,updated_at=? WHERE operation_id=? AND status='running'").bind(code,new Date().toISOString(),opId).run();
    if(providerDispatched)await deferManagedOperationReconciliation(env,opId,scope.tenantId,code);
    else await env.PLATFORM_DB.prepare(`UPDATE managed_service_operations SET status='held',lease_until=NULL,error_code=?,next_reconcile_at=NULL,updated_at=?
      WHERE operation_id=? AND tenant_id=? AND status='running'`).bind(code,new Date().toISOString(),opId,scope.tenantId).run();
    throw error;
  }
}
export async function sweepManagedAgentMailReconciliations(env:AgentsEnv,now=new Date(),limit=10){
  if(!Number.isSafeInteger(limit)||limit<1||limit>25)throw new Error("managed_service_reconciliation_limit_invalid");
  const due=await env.PLATFORM_DB.prepare(`SELECT o.operation_id,o.tenant_id,o.space_id,o.project_id,o.request_json,o.quote_id,
      i.id AS identity_id,i.tenant_id AS identity_tenant_id,i.space_id AS identity_space_id,i.project_id AS identity_project_id,
      i.scope_key,i.owner_user_id,i.email_address,i.address_hash,i.email_provider,i.email_status,i.status AS identity_status,i.autonomy_json
    FROM managed_service_operations o JOIN assistant_agentmail_operations a ON a.operation_id=o.operation_id
    JOIN assistant_communication_identities i ON i.id=a.assistant_identity_id
    WHERE o.provider='agentmail' AND o.service_id='agentmail' AND o.operation_name='provision' AND o.status='uncertain'
      AND o.next_reconcile_at IS NOT NULL AND o.next_reconcile_at<=?
    ORDER BY o.next_reconcile_at,o.created_at LIMIT ?`)
    .bind(now.toISOString(),limit).all<Record<string,string|null>>();
  let reconciled=0,deferred=0,failed=0;
  for(const row of due.results){
    try{
      const spec=JSON.parse(row.request_json??"{}") as Record<string,unknown>;
      if(typeof row.identity_id!=="string"||row.identity_tenant_id!==row.tenant_id||row.identity_space_id!==row.space_id
        ||(row.identity_project_id??null)!==(row.project_id??null)||typeof row.owner_user_id!=="string"
        ||spec.tenantId!==row.tenant_id||spec.spaceId!==row.space_id||spec.projectId!==(row.project_id??null)
        ||typeof spec.agentId!=="string"||typeof spec.display!=="string"||typeof spec.region!=="string"){
        await deferManagedOperationReconciliation(env,row.operation_id!,row.tenant_id!,"managed_service_reconciliation_scope_invalid");failed++;continue;
      }
      const identity:CommunicationIdentity={id:row.identity_id,tenant_id:row.identity_tenant_id!,space_id:row.identity_space_id!,project_id:row.identity_project_id??null,
        scope_key:row.scope_key!,owner_user_id:row.owner_user_id,email_address:row.email_address??null,address_hash:row.address_hash??null,email_provider:row.email_provider!,
        email_status:row.email_status!,status:row.identity_status!,autonomy_json:row.autonomy_json!};
      const scope:CommunicationScope={tenantId:row.tenant_id!,spaceId:row.space_id!,...(row.project_id?{projectId:row.project_id}:{}),userId:identity.owner_user_id,role:"product_end_user"};
      const result=await provisionManagedAgentMail(env,scope,identity,spec.display,row.quote_id??undefined);
      if(result.status==="active")reconciled++;else deferred++;
    }catch(error){
      const code=error instanceof Error&&/^[a-z][a-z0-9_:-]{1,100}$/.test(error.message)?error.message:"managed_service_reconciliation_failed";
      await deferManagedOperationReconciliation(env,row.operation_id!,row.tenant_id!,code).catch(()=>undefined);
      failed++;
    }
  }
  const syncDue=await env.PLATFORM_DB.prepare(`SELECT o.operation_id,o.tenant_id,o.space_id,o.project_id,o.account_id,o.request_json,
      a.id AS linked_account_id,a.tenant_id AS account_tenant_id,a.space_id AS account_space_id,a.project_id AS account_project_id,
      a.owner_user_id,a.status AS account_status,i.id AS identity_id,i.tenant_id AS identity_tenant_id,i.space_id AS identity_space_id,
      i.project_id AS identity_project_id,i.owner_user_id AS identity_owner_user_id,i.status AS identity_status
    FROM managed_service_operations o LEFT JOIN assistant_agentmail_accounts a ON a.id=o.account_id
    LEFT JOIN assistant_communication_identities i ON i.id=a.assistant_identity_id
    WHERE o.provider='agentmail' AND o.service_id='agentmail' AND o.operation_name='agentport_sync' AND o.status='uncertain'
      AND o.next_reconcile_at IS NOT NULL AND o.next_reconcile_at<=?
    ORDER BY o.next_reconcile_at,o.created_at LIMIT ?`)
    .bind(now.toISOString(),Math.max(0,limit-due.results.length)).all<Record<string,string|null>>();
  for(const row of syncDue.results){
    let spec:Record<string,unknown>={};
    try{spec=JSON.parse(row.request_json??"{}")}catch{}
    const validScope=typeof row.operation_id==="string"&&typeof row.tenant_id==="string"&&typeof row.space_id==="string"
      &&row.linked_account_id===row.account_id&&row.account_tenant_id===row.tenant_id&&row.account_space_id===row.space_id
      &&(row.account_project_id??null)===(row.project_id??null)&&row.account_status==="active"&&typeof row.owner_user_id==="string"
      &&row.identity_id&&row.identity_tenant_id===row.tenant_id&&row.identity_space_id===row.space_id
      &&(row.identity_project_id??null)===(row.project_id??null)&&row.identity_owner_user_id===row.owner_user_id&&row.identity_status==="active"
      &&spec.connectionId===row.account_id&&spec.ownerUserId===row.owner_user_id&&spec.projectId===(row.project_id??null)
      &&typeof spec.requestId==="string"&&/^[A-Za-z0-9._:-]{1,160}$/.test(spec.requestId);
    if(!validScope){
      await env.PLATFORM_DB.prepare(`UPDATE managed_service_operations SET status='held',lease_until=NULL,next_reconcile_at=NULL,
        error_code='agentport_sync_scope_changed',updated_at=? WHERE operation_id=? AND tenant_id=? AND status='uncertain'`)
        .bind(now.toISOString(),row.operation_id,row.tenant_id).run();
      deferred++;continue;
    }
    try{
      const scope:CommunicationScope={tenantId:row.tenant_id!,spaceId:row.space_id!,...(row.project_id?{projectId:row.project_id}:{}),userId:row.owner_user_id!,role:"owner"};
      const result=await syncAgentPortAgentMail(env,scope,row.account_id!,String(spec.requestId));
      if(result.synced)reconciled++;else deferred++;
    }catch(error){
      const code=error instanceof Error&&/^[a-z][a-z0-9_:-]{1,100}$/.test(error.message)?error.message:"agentport_sync_reconciliation_failed";
      await deferManagedOperationReconciliation(env,row.operation_id!,row.tenant_id!,code).catch(()=>undefined);
      failed++;
    }
  }
  const revokeDue=await env.PLATFORM_DB.prepare(`SELECT o.operation_id,o.tenant_id,o.request_json,o.status,o.next_reconcile_at
    FROM managed_service_operations o
    WHERE o.provider='agentmail' AND o.service_id='agentmail' AND o.operation_name='owner_unlink' AND o.status='uncertain'
      AND o.next_reconcile_at IS NOT NULL AND o.next_reconcile_at<=?
    ORDER BY o.next_reconcile_at,o.created_at LIMIT ?`)
    .bind(now.toISOString(),Math.max(0,limit-due.results.length-syncDue.results.length)).all<Record<string,string|null>>();
  for(const row of revokeDue.results){
    let spec:Record<string,unknown>={};
    try{spec=JSON.parse(row.request_json??"{}")}catch{}
    const linkId=typeof spec.linkId==="string"?spec.linkId:"";
    const expectedResources=Array.isArray(spec.resources)?spec.resources as Array<Record<string,unknown>>:[];
    const validResources=Array.isArray(spec.resources)&&expectedResources.every(resource=>!!resource&&typeof resource==="object"&&!Array.isArray(resource)
      &&typeof resource.id==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:-]{1,159}$/.test(resource.id)
      &&typeof resource.agentPortAccountId==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:-]{1,159}$/.test(resource.agentPortAccountId));
    expectedResources.sort((left,right)=>String(left.id).localeCompare(String(right.id)));
    if(!row.operation_id||!row.tenant_id||!/^[A-Za-z0-9][A-Za-z0-9._:-]{1,159}$/.test(linkId)||!validResources){
      await env.PLATFORM_DB.prepare(`UPDATE managed_service_operations SET status='held',lease_until=NULL,next_reconcile_at=NULL,
        error_code='managed_service_owner_unlink_scope_invalid',updated_at=? WHERE operation_id=? AND tenant_id=? AND status='uncertain'`)
        .bind(now.toISOString(),row.operation_id,row.tenant_id).run();
      deferred++;continue;
    }
    const claim=await env.PLATFORM_DB.prepare(`UPDATE managed_service_operations SET status='running',lease_until=?,updated_at=?
      WHERE operation_id=? AND tenant_id=? AND status='uncertain' AND next_reconcile_at<=?`)
      .bind(new Date(now.getTime()+120_000).toISOString(),now.toISOString(),row.operation_id,row.tenant_id,now.toISOString()).run();
    if(!claim.meta.changes){deferred++;continue;}
    try{
      const link=await env.PLATFORM_DB.prepare(`SELECT id,owner_type,status FROM managed_service_owner_links WHERE id=? AND tenant_id=?`)
        .bind(linkId,row.tenant_id).first<{id:string;owner_type:string;status:string}>();
      const resources=await env.PLATFORM_DB.prepare(`SELECT id,agentport_account_id FROM managed_service_accounts
        WHERE owner_link_id=? AND tenant_id=? AND provider='agentmail' AND service_id='agentmail' AND connection_mode='user_connected'
          AND lifecycle_state IN ('revoking','revoked') ORDER BY id`)
        .bind(linkId,row.tenant_id).all<{id:string;agentport_account_id:string|null}>();
      const actualResources=resources.results.map(resource=>({id:resource.id,agentPortAccountId:resource.agentport_account_id}));
      if(!link||link.owner_type!=="user"||link.status!=="revoked"
        ||JSON.stringify(actualResources)!==JSON.stringify(expectedResources)){
        await env.PLATFORM_DB.prepare(`UPDATE managed_service_operations SET status='held',lease_until=NULL,next_reconcile_at=NULL,
          error_code='managed_service_owner_unlink_scope_changed',last_reconciled_at=?,updated_at=? WHERE operation_id=? AND tenant_id=? AND status='running'`)
          .bind(now.toISOString(),now.toISOString(),row.operation_id,row.tenant_id).run();
        deferred++;continue;
      }
      const results=await Promise.allSettled(expectedResources.map(resource=>agentPort(env,row.tenant_id!,
        `/accounts/${encodeURIComponent(String(resource.agentPortAccountId))}/revoke`,"POST",{})));
      if(results.some(result=>result.status==="rejected"))throw new Error("agentport_account_revoke_uncertain");
      const at=new Date().toISOString();
      const statements=[] as D1PreparedStatement[];
      if(actualResources.length)statements.push(env.PLATFORM_DB.prepare(`UPDATE managed_service_accounts SET lifecycle_state='revoked',updated_at=?
          WHERE owner_link_id=? AND tenant_id=? AND id IN (${actualResources.map(()=>"?").join(",")}) AND lifecycle_state='revoking'`)
          .bind(at,linkId,row.tenant_id,...actualResources.map(resource=>resource.id)));
      statements.push(
        env.PLATFORM_DB.prepare(`UPDATE managed_service_operations SET status='complete',lease_until=NULL,error_code=NULL,
          next_reconcile_at=NULL,last_reconciled_at=?,updated_at=? WHERE operation_id=? AND tenant_id=? AND status='running'`)
          .bind(at,at,row.operation_id,row.tenant_id));
      await env.PLATFORM_DB.batch(statements);
      reconciled++;
    }catch(error){
      const code=error instanceof Error&&/^[a-z][a-z0-9_:-]{1,100}$/.test(error.message)?error.message:"managed_service_owner_unlink_reconciliation_failed";
      await deferManagedOperationReconciliation(env,row.operation_id,row.tenant_id,code).catch(()=>undefined);
      failed++;
    }
  }
  return {checked:due.results.length+syncDue.results.length+revokeDue.results.length,reconciled,deferred,failed};
}
export async function stopManagedAgentMailRenewal(env:AgentsEnv,scope:CommunicationScope,connectionId:string){
  const account=await env.PLATFORM_DB.prepare(`SELECT id,agentport_agent_id,next_billing_at,mode,status FROM assistant_agentmail_accounts
    WHERE id=? AND tenant_id=? AND space_id=? AND project_id IS ? LIMIT 1`)
    .bind(connectionId,scope.tenantId,scope.spaceId,scope.projectId??null)
    .first<{id:string;agentport_agent_id:string;next_billing_at:string|null;mode:string;status:string}>();
  if(!account||account.mode!=="naelao_managed")throw new Error("agentmail_managed_account_not_found");
  const mandateKey=`agentmail:${account.agentport_agent_id}`;
  const result=await revokeOrganizationPayerMandate(env,scope,mandateKey,"User stopped managed AgentMail renewal.");
  // MS-48 item 1: the per-send mandate (agentmail-send:) is separate from the provision/renew mandate; revoke both. No-op when it was never created.
  const sendResult=await revokeOrganizationPayerMandate(env,scope,`agentmail-send:${account.agentport_agent_id}`,"User stopped managed AgentMail renewal.");
  const at=new Date().toISOString();
  await env.PLATFORM_DB.prepare(`UPDATE assistant_agentmail_accounts SET retire_after=COALESCE(retire_after,next_billing_at),delete_at_period_end=1,updated_at=?
    WHERE id=? AND tenant_id=? AND mode='naelao_managed' AND status IN ('active','billing_hold')`)
    .bind(at,account.id,scope.tenantId).run();
  return {connectionId:account.id,renewalStopped:true,retireAfter:account.next_billing_at,...result,sendMandateRevoked:sendResult.revoked};
}
export async function revokeAgentPortOwnerLink(env:AgentsEnv,scope:CommunicationScope,linkId:string){
  const link=await env.PLATFORM_DB.prepare(`SELECT id,owner_type,owner_id,status FROM managed_service_owner_links
    WHERE id=? AND tenant_id=? LIMIT 1`).bind(linkId,scope.tenantId)
    .first<{id:string;owner_type:string;owner_id:string;status:string}>();
  if(!link||link.owner_type!=="user"||link.owner_id!==scope.userId)throw new Error("managed_service_owner_link_not_found");
  const accounts=await env.PLATFORM_DB.prepare(`SELECT a.id,a.tenant_id,a.space_id,a.project_id,a.assistant_identity_id,a.agentport_agent_id,
      a.agentport_account_id,a.owner_user_id,a.mode,a.pod_id,a.inbox_id,a.email_address,a.credential_ciphertext,a.credential_iv,a.status,m.agentport_account_id AS linked_account_id
    FROM managed_service_accounts m JOIN assistant_agentmail_accounts a ON a.id=m.id
    WHERE m.owner_link_id=? AND m.tenant_id=? AND a.mode='user_connected' ORDER BY a.id LIMIT 200`)
    .bind(linkId,scope.tenantId).all<AgentMailAccount&{linked_account_id:string|null}>();
  const resources=accounts.results.map(account=>({id:account.id,agentPortAccountId:account.linked_account_id})).sort((left,right)=>left.id.localeCompare(right.id));
  if(accounts.results.some(account=>!account.linked_account_id))throw new Error("agentport_owner_link_resource_incomplete");
  const operationId=await stableClientId(`naelao:owner-link-revoke:${scope.tenantId}:${linkId}`);
  const requestJson=JSON.stringify({linkId,resources});
  const requestHash=await hashString(JSON.stringify({tenantId:scope.tenantId,spaceId:scope.spaceId,projectId:scope.projectId??null,requestJson}));
  const at=new Date().toISOString();
  await env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO managed_service_operations(
    operation_id,tenant_id,space_id,project_id,provider,service_id,operation_name,idempotency_key,request_sha256,request_json,status,created_at,updated_at)
    VALUES(?,?,?,?,'agentmail','agentmail','owner_unlink',?,?,?,'pending',?,?)`)
    .bind(operationId,scope.tenantId,scope.spaceId,scope.projectId??null,operationId,requestHash,requestJson,at,at).run();
  let operation=await env.PLATFORM_DB.prepare("SELECT request_sha256,status,lease_until FROM managed_service_operations WHERE operation_id=? AND tenant_id=?")
    .bind(operationId,scope.tenantId).first<{request_sha256:string;status:string;lease_until:string|null}>();
  if(!operation||operation.request_sha256!==requestHash)throw new Error("managed_service_operation_conflict");
  if(operation.status==="complete")return {revoked:true,accountCount:resources.length,deduplicated:true};
  const claim=await env.PLATFORM_DB.prepare(`UPDATE managed_service_operations SET status='running',lease_until=?,error_code=NULL,updated_at=?
    WHERE operation_id=? AND tenant_id=? AND status IN ('pending','held','uncertain')`)
    .bind(new Date(Date.now()+120_000).toISOString(),at,operationId,scope.tenantId).run();
  if(!claim.meta.changes){
    if(operation.status==="running"&&operation.lease_until&&Date.parse(operation.lease_until)>Date.now())return {revoked:false,pending:true,accountCount:resources.length};
    const expired=await env.PLATFORM_DB.prepare(`UPDATE managed_service_operations SET status='running',lease_until=?,error_code=NULL,updated_at=?
      WHERE operation_id=? AND tenant_id=? AND status='running' AND (lease_until IS NULL OR lease_until<=?)`)
      .bind(new Date(Date.now()+120_000).toISOString(),at,operationId,scope.tenantId,at).run();
    if(!expired.meta.changes)return {revoked:false,pending:true,accountCount:resources.length};
  }
  await env.PLATFORM_DB.batch([
    env.PLATFORM_DB.prepare(`UPDATE managed_service_owner_links SET status='revoked',revoked_by_user_id=?,revoked_at=COALESCE(revoked_at,?),updated_at=?
      WHERE id=? AND tenant_id=? AND owner_type='user' AND owner_id=?`)
      .bind(scope.userId,at,at,linkId,scope.tenantId,scope.userId),
    env.PLATFORM_DB.prepare(`UPDATE assistant_agentmail_accounts SET status='retired',credential_ciphertext=NULL,credential_iv=NULL,
      agentmail_webhook_secret_ciphertext=NULL,agentmail_webhook_secret_iv=NULL,agentport_webhook_secret_ciphertext=NULL,
      agentport_webhook_secret_iv=NULL,updated_at=? WHERE id IN (SELECT id FROM managed_service_accounts WHERE owner_link_id=? AND tenant_id=?) AND mode='user_connected'`)
      .bind(at,linkId,scope.tenantId),
    env.PLATFORM_DB.prepare(`UPDATE managed_service_accounts SET lifecycle_state='revoking',updated_at=?
      WHERE owner_link_id=? AND tenant_id=? AND lifecycle_state IN ('active','provisioning','billing_hold','suspended')`)
      .bind(at,linkId,scope.tenantId),
  ]);
  try{
    const results=await Promise.allSettled(resources.map(resource=>
      agentPort(env,scope.tenantId,`/accounts/${encodeURIComponent(resource.agentPortAccountId!)}/revoke`,"POST",{})));
    if(results.some(result=>result.status==="rejected"))throw new Error("agentport_account_revoke_uncertain");
    await env.PLATFORM_DB.prepare("UPDATE managed_service_accounts SET lifecycle_state='revoked',updated_at=? WHERE owner_link_id=? AND tenant_id=? AND lifecycle_state='revoking'")
      .bind(new Date().toISOString(),linkId,scope.tenantId).run();
    await env.PLATFORM_DB.prepare("UPDATE managed_service_operations SET status='complete',lease_until=NULL,error_code=NULL,updated_at=? WHERE operation_id=? AND status='running'")
      .bind(new Date().toISOString(),operationId).run();
    return {revoked:true,accountCount:resources.length};
  }catch(error){
    const code=error instanceof Error&&/^[a-z][a-z0-9_:-]{1,100}$/.test(error.message)?error.message:"managed_service_owner_link_revoke_failed";
    await deferManagedOperationReconciliation(env,operationId,scope.tenantId,code);
    throw error;
  }
}
export async function connectUserAgentMail(env:AgentsEnv,scope:CommunicationScope,identity:CommunicationIdentity,input:{inboxId:string;apiKey:string;region?:string}){
  if(!env.AGENTMAIL_WEBHOOK_URL||!env.AGENTPORT_EVENT_RECEIVER_URL)throw new Error("agentmail_event_delivery_not_configured");
  if(!/^[A-Za-z0-9._:-]{1,200}$/.test(input.inboxId)||input.apiKey.length<16||input.apiKey.length>4096)throw new Error("agentmail_connection_invalid");
  const region=providerRegion(input.region??"us");
  const inbox=await provider(env,input.apiKey,`/inboxes/${encodeURIComponent(input.inboxId)}`,{},region);
  if(inbox.inbox_id!==input.inboxId||typeof inbox.email!=="string")throw new Error("agentmail_inbox_mismatch");
  const {agentId}=await platformIdentity(env,scope,identity);const now=new Date().toISOString();
  const existing=await env.PLATFORM_DB.prepare("SELECT * FROM assistant_agentmail_accounts WHERE tenant_id=? AND agentport_agent_id=? AND inbox_id=?").bind(scope.tenantId,agentId,input.inboxId).first<AgentMailAccount>();
  const accountId=existing?.id??id("amc");const sealed=await sealCommunication(env,identity,accountId,{apiKey:input.apiKey});
  if(existing){
    if(existing.mode!=="user_connected"||existing.owner_user_id!==scope.userId)throw new Error("agentmail_account_owner_conflict");
    await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_accounts SET credential_ciphertext=?,credential_iv=?,email_address=?,provider_region=?,status=CASE WHEN status='active' THEN status ELSE 'provisioning' END,last_error=NULL,updated_at=? WHERE id=?")
      .bind(String(sealed.ciphertext),String(sealed.iv),String(inbox.email),region,now,accountId).run();
  }else{
    const saved=await env.PLATFORM_DB.prepare(`INSERT INTO assistant_agentmail_accounts(id,tenant_id,space_id,project_id,assistant_identity_id,agentport_agent_id,owner_user_id,mode,inbox_id,email_address,credential_ciphertext,credential_iv,status,activated_at,created_at,updated_at,provider_region)
      VALUES(?,?,?,?,?,?,?,'user_connected',?,?,?,?,'provisioning',?,?,?,?)`).bind(accountId,scope.tenantId,scope.spaceId,scope.projectId??null,identity.id,agentId,scope.userId,input.inboxId,String(inbox.email),String(sealed.ciphertext),String(sealed.iv),now,now,now,region).run();
    if(!saved.meta.changes)throw new Error("agentmail_connection_conflict");
  }
  const account=await env.PLATFORM_DB.prepare("SELECT * FROM assistant_agentmail_accounts WHERE id=?").bind(accountId).first<AgentMailAccount>();
  if(!account)throw new Error("agentmail_connection_store_unavailable");
  const link=await linkAgentPort(env,scope,identity,account,{type:"individual",id:scope.userId});
  await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_accounts SET retire_after=COALESCE(retire_after,next_billing_at),updated_at=? WHERE tenant_id=? AND agentport_agent_id=? AND mode='naelao_managed' AND status='active' AND id<>? AND next_billing_at IS NOT NULL")
    .bind(new Date().toISOString(),scope.tenantId,agentId,accountId).run();
  return {connectionId:accountId,address:account.email_address,status:"active",mode:"user_connected",region,...link};
}
/**
 * MS-19: reserve credits for one Naelao-managed AgentMail send. Billing's reserve handler needs no quote for `send`
 * (quotes are required for provision/renew only) but does need an admitted `managed_service_operations` row, an
 * active payer mandate scoped to `agentmail:agentmail:send`, and an active plan entitlement. Operation and
 * reservation IDs derive from the send's idempotency hash; a retry after a released attempt gets the next suffix
 * because Billing never reopens a released reservation.
 */
type ManagedSendBilling={scope:CommunicationScope;operationId:string;reservationId:string;credits:number};
async function reserveManagedSendCredits(env:AgentsEnv,scope:CommunicationScope,account:AgentMailAccount,idemHash:string,requestHash:string):Promise<ManagedSendBilling>{
  const region=account.provider_region??env.AGENTMAIL_REGION;
  if(!region)throw new Error("managed_service_region_not_verified");
  const price=await resolveManagedAgentMailPrice(env,scope,"send",region);
  const base=await stableClientId(`${account.id}:send:${idemHash}`);
  let operationId="",reuse=false;
  for(let attempt=0;attempt<20;attempt++){
    operationId=`agentmail_send_${base}${attempt?`_a${attempt}`:""}`;
    const prior=await env.PLATFORM_DB.prepare("SELECT status,request_sha256 FROM managed_service_operations WHERE operation_id=? AND tenant_id=?")
      .bind(operationId,scope.tenantId).first<{status:string;request_sha256:string}>();
    if(!prior)break;
    if(prior.request_sha256!==requestHash)throw new Error("managed_service_operation_conflict");
    if(prior.status==="failed"){operationId="";continue;}
    if(prior.status==="running"||prior.status==="pending"){reuse=true;break;}
    throw new Error("agentmail_delivery_reconciliation_required");
  }
  if(!operationId)throw new Error("managed_service_operation_conflict");
  const reservationId=`agentmail_send_rsv_${operationId.slice("agentmail_send_".length)}`;
  const billingScope:CommunicationScope={...scope,role:"product_end_user"};
  const mandateId=await ensureOrganizationPayerMandate(env,billingScope,{mandateKey:`agentmail-send:${account.agentport_agent_id}`,provider:"agentmail",serviceId:"agentmail",
    operationName:"send",maxCreditsPerOperation:price.maxCredits,maxCreditsPerPeriod:10_000_000,periodDays:30,allowRenewal:false,agentPortAgentId:account.agentport_agent_id});
  const at=new Date().toISOString();
  if(!reuse)await env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO managed_service_operations(
    operation_id,tenant_id,space_id,project_id,account_id,provider,service_id,capability_version,operation_name,region,idempotency_key,
    request_sha256,status,price_version,reserved_credits,created_at,updated_at)
    VALUES(?,?,?,?,(SELECT id FROM managed_service_accounts WHERE id=? AND tenant_id=?),'agentmail','agentmail',?,'send',?,?,?,'running',?,?,?,?)`)
    .bind(operationId,scope.tenantId,scope.spaceId,scope.projectId??null,account.id,scope.tenantId,price.capabilityVersion,region,operationId,
      requestHash,price.priceVersion,price.credits,at,at).run();
  try{
    await reserveManagedServiceCredits(env,billingScope,{reservationId,operationId,provider:"agentmail",serviceId:"agentmail",operationName:"send",region,
      credits:price.credits,priceVersion:price.priceVersion,agentPortAgentId:account.agentport_agent_id,payerMandateId:mandateId,enforceProjectSpend:true});
  }catch(error){
    await env.PLATFORM_DB.prepare("UPDATE managed_service_operations SET status='failed',error_code=?,updated_at=? WHERE operation_id=? AND tenant_id=? AND status='running'")
      .bind(error instanceof Error?error.message.slice(0,100):"managed_service_reservation_failed",new Date().toISOString(),operationId,scope.tenantId).run();
    throw error;
  }
  await env.PLATFORM_DB.prepare("UPDATE managed_service_operations SET reservation_id=?,updated_at=? WHERE operation_id=? AND tenant_id=?")
    .bind(reservationId,new Date().toISOString(),operationId,scope.tenantId).run();
  return {scope:billingScope,operationId,reservationId,credits:price.credits};
}
async function closeManagedSendOperation(env:AgentsEnv,billing:ManagedSendBilling,status:"complete"|"failed"|"uncertain",errorCode?:string){
  await env.PLATFORM_DB.prepare("UPDATE managed_service_operations SET status=?,error_code=?,updated_at=? WHERE operation_id=? AND tenant_id=?")
    .bind(status,errorCode??null,new Date().toISOString(),billing.operationId,billing.scope.tenantId).run().catch(()=>undefined);
}
type AgentMailSendRun={agentId:string;action:string;capability:string;authorizationKey:string;resourceRef:string;payload:Record<string,unknown>;sendArgs:Record<string,unknown>;requestHash:string;
  idemHash:string;idem:string;call:{method:string;path:string};providerKey:string;approvalId?:string};
/**
 * MS-45: the AgentMail send through the shared execution pipeline. Same checks and billing semantics as the flag-off path
 * (authority, then idempotency and daily limit, then MS-19 reserve, then dispatch with a temporary key, then settle, release or uncertain),
 * plus approval bound to the payload hash for a non-standing policy and an outcome receipt in AgentPort.
 */
async function runAgentMailSendPipeline(env:AgentsEnv,scope:CommunicationScope,account:AgentMailAccount,run:AgentMailSendRun):Promise<Record<string,unknown>>{
  let approvalRequired=false,claimedSlot=false,dailySendLimit=0;
  const operationId=`agentmail_exec_${account.id}_${run.idemHash.slice(0,32)}`;
  return runManagedExecution<Record<string,unknown>,ManagedSendBilling>(env,{
    tenantId:scope.tenantId,spaceId:scope.spaceId,projectId:scope.projectId??null,provider:"agentmail",operationId,
    actor:{kind:"agent",id:run.agentId},principalId:scope.userId,agentId:run.agentId,agentPortAccountId:account.agentport_account_id??"",
    capability:run.capability,resourceRef:run.resourceRef,authorizationKey:run.authorizationKey,operation:run.action,payload:run.payload,
    ...(run.approvalId?{approvalId:run.approvalId}:{}),
    agentPort:agentPortCaller(env,scope.tenantId),
    policy:async()=>{
      const currentPolicy=await assertAgentMailOperationAuthority(env,scope,account,run.sendArgs,true);
      approvalRequired=currentPolicy?.approvalRequired===true;
      dailySendLimit=currentPolicy?.dailySendLimit??0;
      const prior=await env.PLATFORM_DB.prepare("SELECT request_hash,status,provider_message_id FROM assistant_agentmail_sends WHERE connection_id=? AND idempotency_hash=?").bind(account.id,run.idemHash).first<{request_hash:string;status:string;provider_message_id:string|null}>();
      if(prior&&prior.request_hash!==run.requestHash)throw new Error("agentmail_idempotency_conflict");
      if(prior?.status==="sent")return {approvalRequired:false,replay:{...(prior.provider_message_id?{message_id:prior.provider_message_id}:{sent:true}),idempotent:true}};
      if(prior)throw new Error("agentmail_delivery_reconciliation_required");
      return {approvalRequired};
    },
    claim:async()=>{
      const at=new Date().toISOString();
      const claimed=await env.PLATFORM_DB.prepare(`INSERT INTO assistant_agentmail_sends(connection_id,idempotency_hash,request_hash,status,first_attempt_at,updated_at)
        SELECT ?,?,?, 'sending',?,? WHERE (SELECT COUNT(*) FROM assistant_agentmail_sends WHERE connection_id=?
          AND status IN ('sent','sending','indeterminate') AND first_attempt_at>=date('now')) < ?
        ON CONFLICT(connection_id,idempotency_hash) DO NOTHING`)
        .bind(account.id,run.idemHash,run.requestHash,at,at,account.id,dailySendLimit).run();
      if(!claimed.meta.changes){
        const raced=await env.PLATFORM_DB.prepare("SELECT request_hash,status,provider_message_id FROM assistant_agentmail_sends WHERE connection_id=? AND idempotency_hash=?")
          .bind(account.id,run.idemHash).first<{request_hash:string;status:string;provider_message_id:string|null}>();
        if(raced&&raced.request_hash!==run.requestHash)throw new Error("agentmail_idempotency_conflict");
        if(raced?.status==="sent")return {replay:{...(raced.provider_message_id?{message_id:raced.provider_message_id}:{sent:true}),idempotent:true}};
        if(raced)throw new Error("agentmail_delivery_reconciliation_required");
        throw new Error("communication_daily_send_limit");
      }
      claimedSlot=true;
      return {};
    },
    reserve:async()=>env.AGENTMAIL_SEND_BILLING_ENABLED==="true"&&account.mode==="naelao_managed"?reserveManagedSendCredits(env,scope,account,run.idemHash,run.requestHash):null,
    beforeDispatch:async billing=>{if(billing)await markManagedServiceCreditsUncertain(env,billing.scope,billing.reservationId);},
    execute:(_billing,dispatch)=>withTemporaryInboxKey(env,run.providerKey,account.inbox_id,account.provider_region,"message_send",async temporaryKey=>{
      // Race recheck after the temporary key exists: an approved send re-checks the account only (the approver already decided the recipients).
      await assertAgentMailOperationAuthority(env,scope,account,approvalRequired?undefined:run.sendArgs,false);
      await dispatch();
      const sent=await provider(env,temporaryKey,run.call.path,{method:run.call.method,headers:{"Idempotency-Key":run.idem},body:JSON.stringify(run.payload)},account.provider_region);
      return typeof sent.message_id==="string"?{message_id:sent.message_id}:{sent:true};
    }),
    onSuccess:async result=>{
      await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_sends SET status='sent',provider_message_id=?,updated_at=? WHERE connection_id=? AND idempotency_hash=?")
        .bind(typeof result.message_id==="string"?result.message_id:null,new Date().toISOString(),account.id,run.idemHash).run();
    },
    settle:async billing=>{
      const settled=await settleManagedServiceCredits(env,billing.scope,billing.reservationId,billing.credits).then(()=>true,()=>false);
      await closeManagedSendOperation(env,billing,settled?"complete":"uncertain",settled?undefined:"managed_send_settlement_pending");
      return settled;
    },
    release:async(billing,error)=>{
      await releaseManagedServiceCredits(env,billing.scope,billing.reservationId,"no_effect").catch(()=>undefined);
      await closeManagedSendOperation(env,billing,"failed",error instanceof Error?error.message.slice(0,100):"agentmail_send_not_dispatched");
    },
    closeUncertain:async billing=>closeManagedSendOperation(env,billing,"uncertain","agentmail_send_outcome_unknown"),
    onFailure:async(_error,dispatchStarted)=>{
      if(!claimedSlot)return;
      if(dispatchStarted)await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_sends SET status='indeterminate',updated_at=? WHERE connection_id=? AND idempotency_hash=?")
        .bind(new Date().toISOString(),account.id,run.idemHash).run();
      else await env.PLATFORM_DB.prepare("DELETE FROM assistant_agentmail_sends WHERE connection_id=? AND idempotency_hash=? AND status='sending'")
        .bind(account.id,run.idemHash).run();
    },
  });
}
export async function callAgentMailTool(env:AgentsEnv,scope:CommunicationScope,action:string,args:Record<string,unknown>,connectionId?:string,options:{approvalId?:string}={}){
  if(!AGENTMAIL_TOOL_ACTIONS.has(action))throw new Error("agentmail_operation_unsupported");
  const agentId=await ensureAgentPortAssistantIdentity(env,scope);
  const account=await env.PLATFORM_DB.prepare(`SELECT * FROM assistant_agentmail_accounts
    WHERE tenant_id=? AND space_id=? AND project_id IS ? AND agentport_agent_id=? AND status='active'
      AND (? IS NULL OR id=?) AND (mode='naelao_managed' OR owner_user_id=?) ORDER BY created_at DESC LIMIT 1`)
    .bind(scope.tenantId,scope.spaceId,scope.projectId??null,agentId,connectionId??null,connectionId??null,scope.userId).first<AgentMailAccount>();
  if(!account)throw new Error("agentmail_account_not_connected");
  const identity=await env.PLATFORM_DB.prepare("SELECT * FROM assistant_communication_identities WHERE id=? AND tenant_id=? AND space_id=? AND project_id IS ?").bind(account.assistant_identity_id,scope.tenantId,scope.spaceId,scope.projectId??null).first<CommunicationIdentity>();
  if(!identity)throw new Error("assistant_identity_unavailable");
  const key=await providerKeyFor(env,identity,account);
  if(!key)throw new Error("agentmail_provider_not_configured");
  const capability=(["agentmail.send","agentmail.reply","agentmail.reply_all","agentmail.forward","agentmail.draft"].includes(action))?"messages.send":
    action==="agentmail.search"?"email.search":action==="agentmail.threads"?"email.threads":action==="agentmail.attachment"?"email.attachments":"messages.read";
  const operationKey=typeof args.idempotency_key==="string"?args.idempotency_key:JSON.stringify(args);
  const authorizationId=await stableClientId(`${account.id}:${action}:${operationKey}`);
  const providerResourceRef=[account.inbox_id,typeof args.messageId==="string"?args.messageId:"",typeof args.attachmentId==="string"?args.attachmentId:""]
    .filter(Boolean).join(":");
  const sendOperation=["agentmail.send","agentmail.reply","agentmail.reply_all","agentmail.forward"].includes(action);
  // MS-45: with MANAGED_EXECUTION_PIPELINE_ENABLED a send runs through runManagedExecution, which authorizes and checks policy itself.
  const usePipeline=sendOperation&&executionPipelineEnabled(env);
  let currentPolicy:AgentMailSendPolicy|null=null;
  if(!usePipeline){
    const authorization=await agentPort(env,scope.tenantId,`/accounts/${encodeURIComponent(account.agentport_account_id??"")}/actions/authorize`,"POST",
      {agentId,action:capability,idempotencyKey:authorizationId,resourceRef:providerResourceRef});
    if(authorization.result.decision!=="allow")throw new Error("agentmail_action_not_authorized");
    currentPolicy=await assertAgentMailOperationAuthority(env,scope,account,sendOperation?args:undefined);
  }
  const endpoint=`/inboxes/${encodeURIComponent(account.inbox_id)}`;
  const methods:Record<string,{method:string;path:string;body?:unknown}>={
    "agentmail.inbox":{method:"GET",path:`${endpoint}/messages${buildQuery(args)}`},
    "agentmail.search":{method:"GET",path:`${endpoint}/messages/search${buildQuery(args)}`},
    "agentmail.threads":{method:"GET",path:`${endpoint}/threads${buildQuery(args)}`},
    "agentmail.read":{method:"GET",path:`${endpoint}/messages/${encodeURIComponent(String(args.messageId??""))}`},
    "agentmail.attachment":{method:"GET",path:`${endpoint}/messages/${encodeURIComponent(String(args.messageId??""))}/attachments/${encodeURIComponent(String(args.attachmentId??""))}`},
    "agentmail.draft":{method:"POST",path:`${endpoint}/drafts`,body:args},
    "agentmail.send":{method:"POST",path:`${endpoint}/messages/send`,body:args},
    "agentmail.reply":{method:"POST",path:`${endpoint}/messages/${encodeURIComponent(String(args.messageId??""))}/reply`,body:args},
    "agentmail.reply_all":{method:"POST",path:`${endpoint}/messages/${encodeURIComponent(String(args.messageId??""))}/reply-all`,body:args},
    "agentmail.forward":{method:"POST",path:`${endpoint}/messages/${encodeURIComponent(String(args.messageId??""))}/forward`,body:args},
  };
  const call=methods[action];if(!call)throw new Error("agentmail_operation_unsupported");
  if(sendOperation){
    const idem=typeof args.idempotency_key==="string"?args.idempotency_key:"";
    if(!/^[A-Za-z0-9._:-]{1,200}$/.test(idem))throw new Error("agentmail_idempotency_key_required");
    const payload={...(call.body as Record<string,unknown>)};delete payload.idempotency_key;delete payload.messageId;
    const requestHash=await hashString(JSON.stringify(payload)),idemHash=await hashString(idem),at=new Date().toISOString();
    if(usePipeline)return runAgentMailSendPipeline(env,scope,account,{agentId,action,capability,authorizationKey:authorizationId,resourceRef:providerResourceRef,
      payload,sendArgs:args,requestHash,idemHash,idem,call:{method:call.method,path:call.path},providerKey:key,...(options.approvalId?{approvalId:options.approvalId}:{})});
    const prior=await env.PLATFORM_DB.prepare("SELECT request_hash,status,provider_message_id FROM assistant_agentmail_sends WHERE connection_id=? AND idempotency_hash=?").bind(account.id,idemHash).first<{request_hash:string;status:string;provider_message_id:string|null}>();
    if(prior&&prior.request_hash!==requestHash)throw new Error("agentmail_idempotency_conflict");
    if(prior?.status==="sent")return {...(prior.provider_message_id?{message_id:prior.provider_message_id}:{sent:true}),idempotent:true};
    if(prior)throw new Error("agentmail_delivery_reconciliation_required");
    const claimed=await env.PLATFORM_DB.prepare(`INSERT INTO assistant_agentmail_sends(connection_id,idempotency_hash,request_hash,status,first_attempt_at,updated_at)
      SELECT ?,?,?, 'sending',?,? WHERE (SELECT COUNT(*) FROM assistant_agentmail_sends WHERE connection_id=?
        AND status IN ('sent','sending','indeterminate') AND first_attempt_at>=date('now')) < ?
      ON CONFLICT(connection_id,idempotency_hash) DO NOTHING`)
      .bind(account.id,idemHash,requestHash,at,at,account.id,currentPolicy?.dailySendLimit??0).run();
    if(!claimed.meta.changes){
      const raced=await env.PLATFORM_DB.prepare("SELECT request_hash,status,provider_message_id FROM assistant_agentmail_sends WHERE connection_id=? AND idempotency_hash=?")
        .bind(account.id,idemHash).first<{request_hash:string;status:string;provider_message_id:string|null}>();
      if(raced&&raced.request_hash!==requestHash)throw new Error("agentmail_idempotency_conflict");
      if(raced?.status==="sent")return {...(raced.provider_message_id?{message_id:raced.provider_message_id}:{sent:true}),idempotent:true};
      if(raced)throw new Error("agentmail_delivery_reconciliation_required");
      throw new Error("communication_daily_send_limit");
    }
    let dispatchStarted=false,billing:ManagedSendBilling|null=null;
    try{
      // Reservation runs after authority, idempotency and daily-limit checks and before any provider contact. A refusal here
      // throws with dispatchStarted=false, so the catch below deletes the 'sending' row and the daily slot is not consumed.
      if(env.AGENTMAIL_SEND_BILLING_ENABLED==="true"&&account.mode==="naelao_managed")
        billing=await reserveManagedSendCredits(env,scope,account,idemHash,requestHash);
      const sent=await withTemporaryInboxKey(env,key,account.inbox_id,account.provider_region,"message_send",async temporaryKey=>{
        await assertAgentMailOperationAuthority(env,scope,account,args);
        if(billing)await markManagedServiceCreditsUncertain(env,billing.scope,billing.reservationId);
        dispatchStarted=true;
        return provider(env,temporaryKey,call.path,{method:call.method,headers:{"Idempotency-Key":idem},body:JSON.stringify(payload)},account.provider_region);
      });
      await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_sends SET status='sent',provider_message_id=?,updated_at=? WHERE connection_id=? AND idempotency_hash=?")
        .bind(typeof sent.message_id==="string"?sent.message_id:null,new Date().toISOString(),account.id,idemHash).run();
      if(billing){
        // The message is already sent: a settlement failure must not fail the send. The reservation stays 'uncertain' for reconciliation.
        const settled=await settleManagedServiceCredits(env,billing.scope,billing.reservationId,billing.credits).then(()=>true,()=>false);
        await closeManagedSendOperation(env,billing,settled?"complete":"uncertain",settled?undefined:"managed_send_settlement_pending");
      }
      return typeof sent.message_id==="string"?{message_id:sent.message_id}:{sent:true};
    }catch(error){
      if(billing){
        if(dispatchStarted)await closeManagedSendOperation(env,billing,"uncertain","agentmail_send_outcome_unknown");
        else{
          await releaseManagedServiceCredits(env,billing.scope,billing.reservationId,"no_effect").catch(()=>undefined);
          await closeManagedSendOperation(env,billing,"failed",error instanceof Error?error.message.slice(0,100):"agentmail_send_not_dispatched");
        }
      }
      if(dispatchStarted)await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_sends SET status='indeterminate',updated_at=? WHERE connection_id=? AND idempotency_hash=?")
        .bind(new Date().toISOString(),account.id,idemHash).run();
      else await env.PLATFORM_DB.prepare("DELETE FROM assistant_agentmail_sends WHERE connection_id=? AND idempotency_hash=? AND status='sending'")
        .bind(account.id,idemHash).run();
      throw error;
    }
  }
  const permission=action==="agentmail.draft"?"draft_create":"message_read";
  return withTemporaryInboxKey(env,key,account.inbox_id,account.provider_region,permission,temporaryKey=>
    assertAgentMailOperationAuthority(env,scope,account).then(()=>
      provider(env,temporaryKey,call.path,{method:call.method,...(call.body===undefined?{}:{body:JSON.stringify(call.body)})},account.provider_region)));
}
function buildQuery(args:Record<string,unknown>){const params=new URLSearchParams();for(const [key,value]of Object.entries(args))if(typeof value==="string"||typeof value==="number"||typeof value==="boolean")params.set(key,value.toString());const query=params.toString();return query?`?${query}`:"";}
async function hashString(value:string){const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value)));return [...bytes].map(x=>x.toString(16).padStart(2,"0")).join("");}
function normalizeRecipients(value:unknown){const entries=Array.isArray(value)?value:[value];return entries.flatMap(item=>{const address=typeof item==="string"?item:item&&typeof item==="object"?String((item as Record<string,unknown>).email??(item as Record<string,unknown>).address??""):"";return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)?[address.toLowerCase()]:[];});}
function addMonthlyAnniversary(value:string,anchorDay=new Date(value).getUTCDate()){const source=new Date(value);const next=new Date(Date.UTC(source.getUTCFullYear(),source.getUTCMonth()+1,1,source.getUTCHours(),source.getUTCMinutes(),source.getUTCSeconds()));const lastDay=new Date(Date.UTC(next.getUTCFullYear(),next.getUTCMonth()+1,0)).getUTCDate();next.setUTCDate(Math.min(anchorDay,lastDay));return next.toISOString();}
async function renewAgentMailRental(env:AgentsEnv,account:AgentMailAccount & {next_billing_at:string|null},now:Date,at:string):Promise<"billed"|"held"|"noop">{
    const next=account.next_billing_at;if(!next)return "noop";
    const digest=await stableClientId(`${account.id}:${next}:monthly-rental`);const operationId=`agentmail_renew_${digest}`;
    const workflowId=`agentmail_rent_${digest}`;const updated=at;
    const scope:CommunicationScope={tenantId:account.tenant_id,spaceId:account.space_id,...(account.project_id?{projectId:account.project_id}:{}),userId:account.owner_user_id,role:"product_end_user"};
    const registry=await env.PLATFORM_DB.prepare("SELECT capability_version,region FROM managed_service_accounts WHERE id=? AND tenant_id=?")
      .bind(account.id,account.tenant_id).first<{capability_version:number|null;region:string|null}>();
    if(!registry?.region){
      await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_accounts SET status='billing_hold',last_error='managed_service_region_not_verified',updated_at=? WHERE id=? AND status IN ('active','billing_hold')")
        .bind(updated,account.id).run();return "held";
    }
    let price:ManagedAgentMailPrice;
    try{price=await resolveManagedAgentMailPrice(env,scope,"renew",registry.region,now);}
    catch(error){
      const code=error instanceof Error?error.message:"managed_service_price_unconfigured";
      await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_accounts SET status='billing_hold',last_error=?,updated_at=? WHERE id=? AND status IN ('active','billing_hold')")
        .bind(code,updated,account.id).run();
      await env.PLATFORM_DB.prepare("UPDATE managed_service_accounts SET lifecycle_state='billing_hold',updated_at=? WHERE id=? AND tenant_id=?")
        .bind(updated,account.id,account.tenant_id).run();return "held";
    }
    const quoteDigest=await hashString(`agentmail-renew:${operationId}`);const quoteId=`msq_${quoteDigest.slice(0,32)}`;
    const consumedQuote=await env.PLATFORM_DB.prepare(`SELECT tenant_id,space_id,project_id,requester_user_id,plan_tier,provider,service_id,operation_name,
        region,capability_version,price_version,credits,request_sha256,status,operation_id
      FROM managed_service_operation_quotes WHERE quote_id=?`).bind(quoteId)
      .first<{tenant_id:string;space_id:string;project_id:string|null;requester_user_id:string;plan_tier:string;provider:string;service_id:string;operation_name:string;
        region:string;capability_version:number;price_version:string;credits:number;request_sha256:string|null;status:string;operation_id:string|null}>();
    const existingOperation=await env.PLATFORM_DB.prepare(`SELECT quote_id,request_sha256,capability_version FROM managed_service_operations
      WHERE operation_id=? AND tenant_id=?`).bind(operationId,account.tenant_id)
      .first<{quote_id:string|null;request_sha256:string;capability_version:number|null}>();
    if(consumedQuote?.status==="consumed"&&consumedQuote.operation_id===operationId){
      const acceptedSpec={accountId:account.id,nextBillingAt:next,credits:consumedQuote.credits,priceVersion:consumedQuote.price_version,
        capabilityVersion:consumedQuote.capability_version,region:registry.region};
      const acceptedHash=await hashString(JSON.stringify(acceptedSpec));
      let pinnedCapabilityVerified=false;
      try{
        await requireManagedServiceCapability(env.PLATFORM_DB,{provider:"agentmail",serviceId:"agentmail",operation:"renew",
          connectionMode:"naelao_managed",version:consumedQuote.capability_version,region:registry.region,now});
        pinnedCapabilityVerified=true;
      }catch{}
      if(consumedQuote.tenant_id!==account.tenant_id||consumedQuote.space_id!==account.space_id
        ||consumedQuote.project_id!==(account.project_id??null)||consumedQuote.requester_user_id!==account.owner_user_id
        ||consumedQuote.plan_tier!==price.planTier||consumedQuote.provider!=="agentmail"||consumedQuote.service_id!=="agentmail"
        ||consumedQuote.operation_name!=="renew"||consumedQuote.region!==registry.region
        ||!pinnedCapabilityVerified||consumedQuote.credits>price.maxCredits
        ||consumedQuote.request_sha256!==acceptedHash||existingOperation?.quote_id!==quoteId
        ||existingOperation.request_sha256!==acceptedHash||existingOperation.capability_version!==consumedQuote.capability_version){
        await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_accounts SET status='billing_hold',last_error='managed_service_operation_quote_conflict',updated_at=? WHERE id=? AND status IN ('active','billing_hold')")
          .bind(updated,account.id).run();
        await env.PLATFORM_DB.prepare("UPDATE managed_service_accounts SET lifecycle_state='billing_hold',updated_at=? WHERE id=? AND tenant_id=?")
          .bind(updated,account.id,account.tenant_id).run();return "held";
      }
      price={...price,capabilityVersion:consumedQuote.capability_version,priceVersion:consumedQuote.price_version,credits:consumedQuote.credits};
    }
    const requestSpec={accountId:account.id,nextBillingAt:next,credits:price.credits,priceVersion:price.priceVersion,
      capabilityVersion:price.capabilityVersion,region:registry.region};
    const requestHash=await hashString(JSON.stringify(requestSpec));
    const quoteExpiry=new Date(now.getTime()+180_000).toISOString();
    await env.PLATFORM_DB.batch([env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO managed_service_operations(
      operation_id,tenant_id,space_id,project_id,account_id,provider,service_id,capability_version,operation_name,region,idempotency_key,
      request_sha256,status,quote_id,price_version,reserved_credits,created_at,updated_at)
      VALUES(?,?,?,?,?,'agentmail','agentmail',?,'renew',?,?,?,'pending',?,?,?, ?,?)`)
      .bind(operationId,account.tenant_id,account.space_id,account.project_id,account.id,price.capabilityVersion,registry.region,operationId,requestHash,
        quoteId,price.priceVersion,price.credits,updated,updated),
      env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO managed_service_operation_quotes(
        quote_id,tenant_id,space_id,project_id,requester_user_id,plan_tier,provider,service_id,operation_name,region,
        capability_version,price_version,credits,request_sha256,status,operation_id,expires_at,consumed_at,created_at)
        SELECT ?,?,?,?,?,?,'agentmail','agentmail','renew',?,?,?,?,?,'consumed',?,?,?,?
        WHERE EXISTS(SELECT 1 FROM managed_service_operations WHERE operation_id=? AND tenant_id=? AND quote_id=? AND request_sha256=?)`)
        .bind(quoteId,account.tenant_id,account.space_id,account.project_id,account.owner_user_id,price.planTier,registry.region,price.capabilityVersion,
          price.priceVersion,price.credits,requestHash,operationId,quoteExpiry,updated,updated,operationId,account.tenant_id,quoteId,requestHash)]);
    const prior=await env.PLATFORM_DB.prepare("SELECT request_sha256,status,quote_id FROM managed_service_operations WHERE operation_id=? AND tenant_id=?")
      .bind(operationId,account.tenant_id).first<{request_sha256:string;status:string;quote_id:string|null}>();
    if(!prior||prior.request_sha256!==requestHash||prior.quote_id!==quoteId){
      await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_accounts SET status='billing_hold',last_error='managed_service_operation_conflict',updated_at=? WHERE id=? AND status IN ('active','billing_hold')")
        .bind(updated,account.id).run();
      await env.PLATFORM_DB.prepare("UPDATE managed_service_accounts SET lifecycle_state='billing_hold',updated_at=? WHERE id=? AND tenant_id=?")
        .bind(updated,account.id,account.tenant_id).run();return "held";
    }
    const operationClaim=await env.PLATFORM_DB.prepare(`UPDATE managed_service_operations SET status='running',lease_until=?,error_code=NULL,updated_at=?
      WHERE operation_id=? AND tenant_id=? AND (status IN ('pending','held') OR (status='running' AND (lease_until IS NULL OR lease_until<=?)))`)
      .bind(new Date(now.getTime()+120_000).toISOString(),updated,operationId,account.tenant_id,updated).run();
    if(!operationClaim.meta.changes){
      if(prior.status==="complete"){
        const nextBilling=addMonthlyAnniversary(next,new Date(account.activated_at??next).getUTCDate());
        await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_accounts SET status='active',next_billing_at=?,last_error=NULL,updated_at=? WHERE id=? AND status IN ('active','billing_hold') AND next_billing_at=?")
          .bind(nextBilling,updated,account.id,next).run();
        await env.PLATFORM_DB.prepare("UPDATE managed_service_accounts SET lifecycle_state='active',updated_at=? WHERE id=? AND tenant_id=?")
          .bind(updated,account.id,account.tenant_id).run();
      }
      return "noop";
    }
    await env.PLATFORM_DB.prepare("INSERT OR IGNORE INTO assistant_agentmail_operations(operation_id,tenant_id,assistant_identity_id,operation,status,created_at,updated_at) VALUES(?,?,?,'renew','pending',?,?)")
      .bind(operationId,account.tenant_id,account.assistant_identity_id,updated,updated).run();
    const claimed=await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_operations SET status='running',attempt=attempt+1,lease_until=?,updated_at=? WHERE operation_id=? AND ((status IN ('pending','held') AND (lease_until IS NULL OR lease_until<=?)) OR (status='running' AND lease_until<=?))")
      .bind(new Date(now.getTime()+120_000).toISOString(),updated,operationId,updated,updated).run();
    if(!claimed.meta.changes){await env.PLATFORM_DB.prepare("UPDATE managed_service_operations SET status='held',lease_until=NULL,error_code='legacy_operation_busy',updated_at=? WHERE operation_id=? AND status='running'").bind(updated,operationId).run();return "noop";}
    let reserved=false,settled=false,billed=0;
    try{
      if(!registry?.region)throw new Error("managed_service_region_not_verified");
      await reserveManagedServiceCredits(env,scope,{reservationId:workflowId,operationId,provider:"agentmail",serviceId:"agentmail",operationName:"renew",region:registry.region,
        credits:price.credits,priceVersion:price.priceVersion,quoteId,agentPortAgentId:account.agentport_agent_id});reserved=true;
      await env.PLATFORM_DB.prepare("UPDATE managed_service_operations SET reservation_id=?,reserved_credits=?,price_version=?,updated_at=? WHERE operation_id=? AND status='running'")
        .bind(workflowId,price.credits,price.priceVersion,updated,operationId).run();
      await settleManagedServiceCredits(env,scope,workflowId,price.credits);settled=true;
      const nextBilling=addMonthlyAnniversary(next,new Date(account.activated_at??next).getUTCDate());
      await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_accounts SET status='active',next_billing_at=?,last_error=NULL,updated_at=? WHERE id=? AND status IN ('active','billing_hold') AND next_billing_at=?")
        .bind(nextBilling,updated,account.id,next).run();
      await env.PLATFORM_DB.prepare("UPDATE managed_service_accounts SET lifecycle_state='active',updated_at=? WHERE id=? AND tenant_id=?")
        .bind(updated,account.id,account.tenant_id).run();
      await env.PLATFORM_DB.prepare("UPDATE managed_service_operations SET status='complete',lease_until=NULL,error_code=NULL,provider_operation_ref=?,result_ref=?,updated_at=? WHERE operation_id=? AND status='running'")
        .bind(account.inbox_id,account.id,updated,operationId).run();
      await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_operations SET status='complete',lease_until=NULL,error_code=NULL,updated_at=? WHERE operation_id=? AND status='running'").bind(updated,operationId).run();billed++;
    }catch(error){
      if(reserved&&!settled)await releaseManagedServiceCredits(env,scope,workflowId,"no_effect").catch(()=>undefined);
      const code=error instanceof Error&&/^[a-z][a-z0-9_:-]{1,100}$/.test(error.message)?error.message:"managed_email_renewal_failed";
      await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_accounts SET status='billing_hold',last_error=?,updated_at=? WHERE id=? AND status IN ('active','billing_hold')").bind(code,updated,account.id).run();
      await env.PLATFORM_DB.prepare("UPDATE managed_service_accounts SET lifecycle_state='billing_hold',updated_at=? WHERE id=? AND tenant_id=?")
        .bind(updated,account.id,account.tenant_id).run();
      await env.PLATFORM_DB.prepare("UPDATE managed_service_operations SET status=?,lease_until=NULL,error_code=?,updated_at=? WHERE operation_id=? AND status='running'")
        .bind(settled?"complete":"held",code,updated,operationId).run();
      await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_operations SET status='held',lease_until=NULL,error_code=?,updated_at=? WHERE operation_id=? AND status='running'").bind(code,updated,operationId).run();
    }
    return billed?"billed":"held";
}
/** MS-36: the AgentMail monthly rental as the first managed subscription type (`agentmail_rental`). Used only when MANAGED_SUBSCRIPTIONS_ENABLED is "true". */
const AGENTMAIL_SUBSCRIPTION_OFFERING_ID="offering-agentmail-agentmail";
const AGENTMAIL_DUE_FILTER="mode='naelao_managed' AND status IN ('active','billing_hold') AND retire_after IS NULL";
const agentMailRentalSubscriptionHandler:SubscriptionTypeHandler={
  async renew(env,sub,now){
    const at=now.toISOString();
    const row=await env.PLATFORM_DB.prepare(`SELECT * FROM assistant_agentmail_accounts WHERE id=? AND tenant_id=? AND ${AGENTMAIL_DUE_FILTER}`)
      .bind(sub.resource_id,sub.tenant_id).first<AgentMailAccount & {next_billing_at:string|null}>();
    if(!row||!row.next_billing_at)return {status:"cancelled"};
    if(row.next_billing_at>at)return {status:"noop",periodEnd:Date.parse(row.next_billing_at)};
    const outcome=await renewAgentMailRental(env,row,now,at);
    const after=await env.PLATFORM_DB.prepare("SELECT next_billing_at,last_error FROM assistant_agentmail_accounts WHERE id=? AND tenant_id=?")
      .bind(sub.resource_id,sub.tenant_id).first<{next_billing_at:string|null;last_error:string|null}>();
    if(after?.next_billing_at&&after.next_billing_at!==row.next_billing_at)return {status:"renewed",periodEnd:Date.parse(after.next_billing_at),billed:outcome==="billed"};
    if(outcome==="held")return {status:"failed",code:after?.last_error??"managed_email_renewal_failed"};
    return {status:"noop"};
  },
  async onSuspended(env,sub,now){
    await env.PLATFORM_DB.prepare("UPDATE managed_service_accounts SET lifecycle_state='suspended',updated_at=? WHERE id=? AND tenant_id=?")
      .bind(now.toISOString(),sub.resource_id,sub.tenant_id).run();
  },
};
async function enrollDueAgentMailSubscriptions(env:AgentsEnv,now:Date,at:string){
  const missing=await env.PLATFORM_DB.prepare(`SELECT * FROM assistant_agentmail_accounts a WHERE ${AGENTMAIL_DUE_FILTER} AND next_billing_at IS NOT NULL AND next_billing_at<=?
    AND NOT EXISTS(SELECT 1 FROM managed_service_subscriptions s WHERE s.tenant_id=a.tenant_id AND s.resource_id=a.id) ORDER BY next_billing_at LIMIT 50`)
    .bind(at).all<AgentMailAccount & {next_billing_at:string|null;activated_at:string|null}>();
  const graceDays=await resolveOfferingGraceDays(env.PLATFORM_DB,AGENTMAIL_SUBSCRIPTION_OFFERING_ID);
  for(const account of missing.results){
    const end=Date.parse(account.next_billing_at!);
    const start=Date.parse(account.activated_at??"");
    await enrollManagedSubscription(env.PLATFORM_DB,{tenantId:account.tenant_id,resourceId:account.id,subscriptionType:"agentmail_rental",
      offeringId:AGENTMAIL_SUBSCRIPTION_OFFERING_ID,priceVersion:"agentmail-rental",periodStart:Number.isFinite(start)&&start<end?start:end,periodEnd:end,
      graceDays,notifyUserId:account.owner_user_id,upstreamCommitment:{provider:"agentmail",resource:account.inbox_id},now:now.getTime()});
  }
}
export async function sweepManagedAgentMailRentals(env:AgentsEnv,now=new Date()){
  if(!env.BILLING_WORKER)return {checked:0,billed:0,held:0,review:0};
  const at=now.toISOString();
  const expired=await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_accounts SET status='retirement_review_required',updated_at=? WHERE mode='naelao_managed' AND status='active' AND retire_after IS NOT NULL AND retire_after<=?").bind(at,at).run();
  if(expired.meta.changes)await env.PLATFORM_DB.prepare(`UPDATE managed_service_accounts SET lifecycle_state='retirement_review_required',updated_at=?
    WHERE provider='agentmail' AND id IN (SELECT id FROM assistant_agentmail_accounts WHERE mode='naelao_managed' AND status='retirement_review_required' AND retire_after<=?)`).bind(at,at).run();
  if(managedSubscriptionsEnabled(env)){
    await enrollDueAgentMailSubscriptions(env,now,at);
    const swept=await sweepManagedSubscriptions(env,{agentmail_rental:agentMailRentalSubscriptionHandler},now);
    return {checked:swept.checked,billed:swept.billed,held:swept.held,review:expired.meta.changes};
  }
  const due=await env.PLATFORM_DB.prepare("SELECT * FROM assistant_agentmail_accounts WHERE mode='naelao_managed' AND status IN ('active','billing_hold') AND retire_after IS NULL AND next_billing_at<=? ORDER BY next_billing_at LIMIT 50")
    .bind(at).all<AgentMailAccount & {next_billing_at:string|null}>();
  let billed=0,held=0;
  await Promise.all(due.results.map(async account=>{
    const outcome=await renewAgentMailRental(env,account,now,at);
    if(outcome==="billed")billed++;else if(outcome==="held")held++;
  }));
  return {checked:due.results.length,billed,held,review:expired.meta.changes};
}
async function verifyAgentPortNotification(secret:string,headers:Headers,raw:string){
  const timestamp=headers.get("x-agentport-timestamp")??"",signature=headers.get("x-agentport-signature")??"";
  return (await verifyAgentPortEventWebhook({secret,timestamp,signature,raw:new TextEncoder().encode(raw)})).valid;
}
async function payloadHash(value:unknown){const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(value)));return [...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,"0")).join("");}
export async function receiveAgentMailWebhook(env:AgentsEnv,connectionId:string,request:Request){
  const account=await env.PLATFORM_DB.prepare("SELECT * FROM assistant_agentmail_accounts WHERE id=? AND status='active'").bind(connectionId).first<AgentMailAccount & {agentmail_webhook_secret_ciphertext:string|null;agentmail_webhook_secret_iv:string|null}>();
  if(!account?.agentmail_webhook_secret_ciphertext||!account.agentmail_webhook_secret_iv)return Response.json({error_code:"agentmail_webhook_unavailable"},{status:404});
  const raw=await readBoundedRequestText(request,2*1024*1024).catch(()=>null);if(raw===null)return Response.json({error_code:"webhook_payload_invalid"},{status:413});
  const identity={id:account.assistant_identity_id,tenant_id:account.tenant_id} as CommunicationIdentity;
  const secret=String((await openCommunication(env,identity,account.id,{ciphertext:account.agentmail_webhook_secret_ciphertext,iv:account.agentmail_webhook_secret_iv,algorithm:"aes-256-gcm"})).secret??"");
  // MS-46: the svix verifier lives in the provider-event module. Flag off verifies here; flag on, `ingestProviderEvent` verifies first (MS-49).
  if(!providerEventModuleEnabled(env)&&!await agentMailProviderEventAdapter.verifyWebhook({rawBody:raw,headers:request.headers,secret}))return Response.json({error_code:"webhook_signature_invalid"},{status:401});
  const moduleOn=providerEventModuleEnabled(env);
  const reference=()=>Response.json({error_code:"webhook_reference_invalid"},{status:400});
  // The route's own side effects (event receipt journal, then the AgentPort hand-off). Flag on it runs as the module's delivery, after the dedup claim.
  const deliver=async(eventId:string,messageId:string,threadId:string):Promise<Response>=>{
    const at=new Date().toISOString();
    await env.PLATFORM_DB.prepare("INSERT OR IGNORE INTO assistant_agentmail_event_receipts(account_id,event_id,event_type,message_ref,thread_ref,status,created_at,updated_at) VALUES(?,?,'message.received',?,?,'pending',?,?)").bind(account.id,eventId,messageId,threadId,at,at).run();
    const receipt=await env.PLATFORM_DB.prepare("SELECT status,message_ref,thread_ref FROM assistant_agentmail_event_receipts WHERE account_id=? AND event_id=?").bind(account.id,eventId).first<{status:string;message_ref:string|null;thread_ref:string|null}>();
    if(!receipt||receipt.message_ref!==messageId||receipt.thread_ref!==threadId)return Response.json({error_code:"event_idempotency_conflict"},{status:409});
    if(receipt.status==="queued")return new Response(null,{status:204});
    const serviceId=`agentmail:${account.tenant_id}`;
    const posted=await agentPort(env,account.tenant_id,"/events","POST",{serviceId,accountId:account.agentport_account_id,providerEventId:eventId,eventType:"message.received",threadRef:threadId,dataRef:messageId});
    if(posted.response.status!==202&&posted.response.status!==200)return Response.json({error_code:"agentport_event_ingest_failed"},{status:503});
    await env.PLATFORM_DB.prepare("UPDATE assistant_agentmail_event_receipts SET status='queued',updated_at=? WHERE account_id=? AND event_id=?").bind(new Date().toISOString(),account.id,eventId).run();
    return new Response(null,{status:204});
  };
  if(moduleOn){
    // MS-49: verify -> normalize -> tenant from provider_resource_ref (the inbox this account owns) -> dedup claim -> grant screen -> receipt journal and hand-off.
    // Provider-facing statuses are those of the legacy path below.
    const gated=await ingestProviderEvent(env,agentMailProviderEventAdapter,{rawBody:raw,headers:request.headers,secret,
      resolveResource:async ref=>ref===account.inbox_id?{resourceId:account.id,tenantId:account.tenant_id}:null,
      grantActive:async()=>!account.agentport_account_id||!account.agentport_agent_id||!await agentGrantIsRevoked(env.PLATFORM_DB,account.tenant_id,account.agentport_account_id,account.agentport_agent_id),
      deliver:async envelope=>({response:await deliver(envelope.id,envelope.data.message_id??"",envelope.data.thread_id??"")})});
    if(gated.error)throw gated.error;
    if(gated.outcome==="unauthorized")return Response.json({error_code:"webhook_signature_invalid"},{status:401});
    if(gated.outcome==="duplicate"||gated.outcome==="grant_revoked")return new Response(null,{status:204});
    if(gated.outcome==="dead_lettered")return reference();
    if(gated.outcome==="ignored"){
      // The adapter keeps only message.received events with every reference; the route still answers each other case as before.
      let event:Record<string,unknown>;try{event=JSON.parse(raw) as Record<string,unknown>;}catch{return Response.json({error_code:"webhook_json_invalid"},{status:400});}
      if(event.event_type!=="message.received")return new Response(null,{status:204});
      const fields=readAgentMailEvent(event);
      await deadLetterProviderEvent(env.PLATFORM_DB,{provider:"agentmail",eventId:fields.eventId||"unknown",eventType:"message.received",resourceRef:typeof fields.inboxId==="string"?fields.inboxId:null,reason:"event_reference_invalid",rawBody:raw});
      return reference();
    }
    return gated.response??new Response(null,{status:204});
  }
  let event:Record<string,unknown>;try{event=JSON.parse(raw) as Record<string,unknown>;}catch{return Response.json({error_code:"webhook_json_invalid"},{status:400});}
  if(event.event_type!=="message.received")return new Response(null,{status:204});
  const {eventId,messageId,threadId,inboxId}=readAgentMailEvent(event);
  if(!eventId||!messageId||!threadId||inboxId!==account.inbox_id)return reference();
  return deliver(eventId,messageId,threadId);
}
export async function receiveAgentPortNotification(env:AgentsEnv,connectionId:string,request:Request){
  const account=await env.PLATFORM_DB.prepare("SELECT * FROM assistant_agentmail_accounts WHERE id=? AND status='active'").bind(connectionId).first<AgentMailAccount & {agentport_webhook_secret_ciphertext:string|null;agentport_webhook_secret_iv:string|null;agentport_subscription_id:string|null}>();
  if(!account?.agentport_webhook_secret_ciphertext||!account.agentport_webhook_secret_iv||!account.agentport_subscription_id)return Response.json({error_code:"agentport_subscription_unavailable"},{status:404});
  const raw=await readBoundedRequestText(request,64*1024).catch(()=>null);if(raw===null)return Response.json({error_code:"event_payload_invalid"},{status:413});
  const identity={id:account.assistant_identity_id,tenant_id:account.tenant_id} as CommunicationIdentity;
  const secret=String((await openCommunication(env,identity,account.id,{ciphertext:account.agentport_webhook_secret_ciphertext,iv:account.agentport_webhook_secret_iv,algorithm:"aes-256-gcm"})).secret??"");
  if(!await verifyAgentPortNotification(secret,request.headers,raw))return Response.json({error_code:"event_signature_invalid"},{status:401});
  let notification:Record<string,unknown>;try{notification=JSON.parse(raw) as Record<string,unknown>;}catch{return Response.json({error_code:"event_json_invalid"},{status:400});}
  const required={id:"eventId",deliveryId:"deliveryId",subscriptionId:"subscriptionId",agentId:"agentId",serviceId:"serviceId",accountId:"accountId",type:"eventType",threadRef:"threadRef",dataRef:"dataRef"};
  const event=Object.fromEntries(Object.entries(required).map(([key,target])=>[target,notification[key]]));
  if(notification.subscriptionId!==account.agentport_subscription_id||notification.agentId!==account.agentport_agent_id||notification.serviceId!==`agentmail:${account.tenant_id}`||notification.accountId!==account.agentport_account_id||notification.type!=="message.received"||typeof notification.id!=="string"||typeof notification.deliveryId!=="string"||typeof notification.threadRef!=="string"||typeof notification.dataRef!=="string")return Response.json({error_code:"event_reference_mismatch"},{status:403});
  const hash=await payloadHash(event);const at=new Date().toISOString();
  await env.PLATFORM_DB.prepare("INSERT OR IGNORE INTO assistant_agentport_event_receipts(delivery_id,account_id,event_id,status,payload_hash,created_at,updated_at) VALUES(?,?,?,'pending',?,?,?)").bind(String(notification.deliveryId),account.id,String(notification.id),hash,at,at).run();
  const receipt=await env.PLATFORM_DB.prepare("SELECT status,payload_hash FROM assistant_agentport_event_receipts WHERE delivery_id=?").bind(String(notification.deliveryId)).first<{status:string;payload_hash:string}>();
  if(!receipt||receipt.payload_hash!==hash)return Response.json({error_code:"event_delivery_conflict"},{status:409});
  if(receipt.status==="queued")return new Response(null,{status:204});
  const consumerId=`naelao:${connectionId}`;const claim=await agentPort(env,account.tenant_id,`/events/${encodeURIComponent(String(notification.id))}/claim`,"POST",{agentId:account.agentport_agent_id,deliveryId:String(notification.deliveryId),consumerId,ttlSeconds:120});
  if(claim.result.claimed!==true)return Response.json({error_code:"event_claim_unavailable"},{status:503});
  if(!env.CHANNEL_SESSIONS)return Response.json({error_code:"session_queue_unavailable"},{status:503});
  const incomingRequestId=request.headers.get("x-request-id")??"";const queueMessage={type:"provider_event_reference",request_id:/^[A-Za-z0-9._:-]{1,128}$/.test(incomingRequestId)?incomingRequestId:crypto.randomUUID(),tenantId:account.tenant_id,spaceId:account.space_id,...(account.project_id?{projectId:account.project_id}:{}),agentId:account.agentport_agent_id,connectionId:account.id,accountId:String(notification.accountId),subscriptionId:String(notification.subscriptionId),eventId:String(notification.id),deliveryId:String(notification.deliveryId),serviceId:String(notification.serviceId),eventType:String(notification.type),threadRef:String(notification.threadRef),dataRef:String(notification.dataRef)} as const;
  await env.CHANNEL_SESSIONS.send(queueMessage);
  const ack=await agentPort(env,account.tenant_id,`/events/${encodeURIComponent(String(notification.id))}/ack`,"POST",{agentId:account.agentport_agent_id,deliveryId:String(notification.deliveryId),consumerId,result:"delivered"});
  if(ack.result.acknowledged!==true)return Response.json({error_code:"event_acknowledgment_failed"},{status:503});
  await env.PLATFORM_DB.prepare("UPDATE assistant_agentport_event_receipts SET status='queued',updated_at=? WHERE delivery_id=?").bind(new Date().toISOString(),String(notification.deliveryId)).run();
  return new Response(null,{status:204});
}
