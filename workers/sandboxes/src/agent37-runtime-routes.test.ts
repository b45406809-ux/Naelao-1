import { afterEach, describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { sealConnection } from "./connection-crypto.js";
import { sealSandboxRecord } from "./record-crypto.js";
import { projectAccountName } from "@naelao/sandboxes-core";
import app from "./index.js";

const secret="runtime-route-secret",digest=`sha256:${"a".repeat(64)}`;

class Statement {
  values:unknown[]=[];
  constructor(readonly db:RuntimeDb,readonly sql:string){}
  bind(...values:unknown[]){this.values=values;return this;}
  first<T>(){return Promise.resolve(this.db.first<T>(this.sql,this.values));}
  all<T>(){return Promise.resolve({results:this.db.all<T>(this.sql,this.values)});}
  run(){return Promise.resolve(this.db.run(this.sql,this.values));}
}

class RuntimeDb {
  readonly operations=new Map<string,Record<string,unknown>>();
  readonly executions=new Map<string,Record<string,unknown>>();
  readonly transfers=new Map<string,Record<string,unknown>>();
  readonly deletions=new Map<string,Record<string,unknown>>();
  allocation:Record<string,unknown>|null=null;
  spaceConfig:Record<string,unknown>={};
  computer:Record<string,unknown>;
  connectionStatus="configured_unverified";
  failNextBatch=false;
  loseNextClaim=false;
  workspaceErased=false;
  constructor(row:Record<string,unknown>){this.computer=row;}
  prepare(sql:string){return new Statement(this,sql);}
  first<T>(sql:string,values:unknown[]):T|null{
    if(sql.includes("SELECT config_json FROM spaces"))return {config_json:JSON.stringify(this.spaceConfig)} as T;
    if(sql.startsWith("SELECT id,space_id,project_id FROM sandbox_computers"))return {id:this.computer.id,space_id:this.computer.space_id,project_id:this.computer.project_id} as T;
    if (sql.includes("FROM sandbox_computers c LEFT JOIN sandbox_connections")) {
      if (values[0] !== this.computer.id || values[1] !== this.computer.tenant_id ||
        values[2] !== this.computer.owner_id || this.computer.deleted_at != null) return null;
      return { ...this.computer, connection_status: this.connectionStatus } as T;
    }
    if(sql.includes("FROM sandbox_computers c")&&sql.includes("JOIN sandbox_connections conn"))return {connection_status:this.connectionStatus,deleted_at:null} as T;
    if(sql.includes("FROM sandbox_allocations")&&sql.includes("WHERE computer_id=?"))return this.allocation as T|null;
    if(sql.includes("FROM sandbox_operations")&&sql.includes("WHERE id=?"))return ([...this.operations.values()].find(row=>row.id===values[0])??null) as T|null;
    if(sql.includes("FROM sandbox_operations")&&sql.includes("idempotency_key"))return (this.operations.get(`${values[0]}:${values[1]}`)??null) as T|null;
    if(sql.includes("FROM sandbox_executions")&&sql.includes("idempotency_key"))return ([...this.executions.values()].find(row=>row.computer_id===values[0]&&row.idempotency_key===values[1])??null) as T|null;
    if(sql.includes("FROM sandbox_artifact_transfers a")&&sql.includes("JOIN sandbox_computers c")){
      const row=this.transfers.get(String(values[0]));
      return row&&row.tenant_id===values[1]&&row.owner_id===values[2]&&row.computer_id===values[3]&&this.computer.deleted_at==null&&!this.workspaceErased
        ?{...row,created_at:row.created_at??"2026-12-09T00:00:00.000Z",updated_at:row.updated_at??"2026-12-09T00:00:00.000Z"} as T:null;
    }
    if(sql.includes("FROM sandbox_artifact_transfers")&&sql.includes("WHERE id=? AND tenant_id=? AND owner_id=? AND computer_id=?")){
      const row=this.transfers.get(String(values[0]));
      return row&&row.tenant_id===values[1]&&row.owner_id===values[2]&&row.computer_id===values[3]?row as T:null;
    }
    if(sql.includes("FROM sandbox_artifact_transfers")&&sql.includes("WHERE computer_id=? AND idempotency_key=?"))return ([...this.transfers.values()].find(row=>row.computer_id===values[0]&&row.idempotency_key===values[1])??null) as T|null;
    if(sql.includes("FROM sandbox_executions")&&sql.includes("WHERE id=?"))return this.executions.get(String(values[0])) as T|null;
    if(sql.includes("FROM sandbox_artifact_transfers")&&sql.includes("WHERE id=?"))return this.transfers.get(String(values[0])) as T|null;
    return null;
  }
  all<T>(sql:string,_values:unknown[]):T[]{
    if(sql.includes("SELECT DISTINCT account FROM sandbox_executions"))
      return [...new Set([...this.executions.values()].filter(row=>(row.status==="running"||row.status==="indeterminate")&&row.account).map(row=>row.account))].map(account=>({account}) as T);
    if(sql.includes("FROM sandbox_computers c WHERE tenant_id=?")){
      const operation=[...this.operations.values()].find(item=>item.id===this.computer.active_operation_id);
      return [{...this.computer,active_operation_type:operation?.operation??null,active_operation_status:operation?.status??null} as T];
    }
    if(sql.includes("SELECT id AS allocation_id,connection_id,provider,external_id,generation FROM sandbox_allocations")){
      return this.allocation&&this.allocation.status!=="destroyed"?[{allocation_id:this.allocation.id,connection_id:this.allocation.connection_id,provider:this.allocation.provider,
        external_id:this.allocation.external_id,generation:this.allocation.generation} as T]:[];
    }
    return [];
  }
  run(sql:string,v:unknown[]){
    let changes=1;
    if(sql.includes("INSERT INTO sandbox_operations")){
      const completed = sql.includes("'complete'");
      const transition = sql.includes("VALUES (?,?,?, ?,?,?");
      const offset=transition?1:0;
      const row={id:v[0],tenant_id:v[1],computer_id:v[2],operation:transition?v[3]:"start",idempotency_key:v[3+offset],
        payload_hash:v[4+offset],status:completed?"complete":"pending",generation:v[5+offset],result_json:completed?v[6]:null,error_code:null};
      const key=`${row.tenant_id}:${row.idempotency_key}`;
      if(this.operations.has(key))throw new Error("duplicate operation key");
      this.operations.set(key,row);
    }else if(sql.includes("UPDATE sandbox_operations SET status='running'")){
      const row=[...this.operations.values()].find(item=>item.id===v[2]);
      if(this.loseNextClaim){this.loseNextClaim=false;changes=0;}else if(row)row.status="running";else changes=0;
    }else if(sql.includes("UPDATE sandbox_operations SET status='conflicted'")){
      const row=[...this.operations.values()].find(item=>item.id===v[1]&&item.status==="pending");
      if(row){row.status="conflicted";row.error_code=sql.match(/error_code='([^']+)'/)?.[1]??null;}else changes=0;
    }else if(sql.includes("UPDATE sandbox_allocations SET status='error'")||sql.includes("UPDATE sandbox_allocations SET status='unknown'")){
      if(this.allocation&&this.allocation.id===v[1]&&this.allocation.status==="intent")this.allocation={...this.allocation,status:sql.includes("'error'")?"error":"unknown"};else changes=0;
    }else if(sql.includes("UPDATE sandbox_computers SET state='configured',active_operation_id=NULL")){
      if(this.computer.active_operation_id===v[2])this.computer={...this.computer,state:"configured",active_operation_id:null};else changes=0;
    }else if(sql.includes("UPDATE sandbox_connections SET execution_key_check_status='failed'")){
      this.computer={...this.computer,execution_key_check_status:"failed",execution_key_check_error_code:v[0]};
    }else if(sql.includes("UPDATE sandbox_operations SET status='complete'")){
      const row=[...this.operations.values()].find(item=>item.id===v[2]);if(row){row.status="complete";row.result_json=v[0];row.error_code=null;}
    }else if(sql.includes("UPDATE sandbox_operations SET status='failed'")){
      const row=[...this.operations.values()].find(item=>item.id===v[v.length-1]);if(row){row.status="failed";row.error_code=sql.match(/error_code='([^']+)'/)?.[1]??v[0];}
    }else if(sql.includes("UPDATE sandbox_operations SET status='indeterminate'")){
      const row=[...this.operations.values()].find(item=>item.id===v[v.length-1]);if(row){row.status="indeterminate";row.error_code=v[0];}
    }else if(sql.includes("UPDATE sandbox_computers SET state=?,active_operation_id=?,updated_at=?")){
      if(this.computer.id!==v[3]||this.computer.state!==v[4]||this.computer.active_operation_id!=null||this.computer.deleted_at!=null)changes=0;
      else this.computer={...this.computer,state:v[0],active_operation_id:v[1]};
    }else if(sql.includes("UPDATE sandbox_computers SET state='provisioning'")){
      this.computer={...this.computer,allocation_generation:v[0],active_operation_id:v[1],state:"provisioning"};
    }else if(sql.includes("INSERT INTO sandbox_allocations")){
      this.allocation={id:v[0],computer_id:v[1],connection_id:v[2],provider:"agent37",external_id:null,generation:v[3],status:"intent",operation_id:v[4],image_digest:null};
    }else if(sql.includes("UPDATE sandbox_allocations SET external_id=?")){
      if(this.allocation){this.allocation.external_id=v[0];this.allocation.status="active";}
    }else if(sql.includes("INSERT OR IGNORE INTO sandbox_provider_deletion_operations")){
      if(!this.deletions.has(String(v[0])))this.deletions.set(String(v[0]),{id:v[0],tenant_id:v[1],allocation_id:v[5],external_id:v[8],generation:v[9],status:v[11],reason_code:v[12]});
      else changes=0;
    }else if(sql.includes("UPDATE sandbox_computers SET state=CASE")){
      this.computer={...this.computer,state:this.allocation?.external_id?"deleting":"recovery_required"};
    }else if(sql.includes("UPDATE sandbox_allocations SET image_digest=?")){
      if(this.allocation)this.allocation.image_digest=v[0];
    }else if(sql.includes("UPDATE sandbox_connections SET execution_key_check_status='verified'")){
      if(this.connectionStatus==="revoked")changes=0;
      else this.computer={...this.computer,execution_key_check_status:"verified"};
    }else if(sql.includes("UPDATE sandbox_computers SET state='running'")){
      this.computer={...this.computer,state:"running",active_operation_id:null};
    }else if(sql.includes("UPDATE sandbox_computers SET state=?,active_operation_id=NULL")){
      this.computer={...this.computer,state:v[0],active_operation_id:null};
    }else if(sql.includes("UPDATE sandbox_allocations SET status=?,updated_at=?")){
      if(this.allocation)this.allocation={...this.allocation,status:v[0]};
    }else if(sql.includes("UPDATE sandbox_executions SET status=?")){
      const row=this.executions.get(String(v[8]));if(row){row.status=v[0];row.exit_code=v[1];row.truncated=v[2];row.publication_id=v[3];row.workspace_state=v[4];row.result_ciphertext=v[5];row.result_iv=v[6];}
    }else if(sql.includes("INSERT INTO sandbox_executions")){
      const row={id:v[0],tenant_id:v[1],owner_id:v[2],computer_id:v[3],idempotency_key:v[4],payload_hash:v[5],status:"running",created_at:v[6],updated_at:v[7],request_ciphertext:v[8],request_iv:v[9],provider_execution_name:v[10],recovery_after:v[11],allocation_id:v[12],allocation_generation:v[13],agentport_agent_id:v[14],account:v[15]};
      this.executions.set(String(v[0]),row);
    }else if(sql.includes("INSERT INTO sandbox_artifact_transfers")){
      const row={id:v[0],tenant_id:v[1],owner_id:v[2],computer_id:v[3],allocation_id:v[4],allocation_generation:v[5],direction:v[6],idempotency_key:v[7],payload_hash:v[8],status:"running",request_json:v[9],created_at:v[10],updated_at:v[11]};
      this.transfers.set(String(v[0]),row);
    }else if(sql.includes("UPDATE sandbox_executions SET status=?")){
      const row=this.executions.get(String(v[8]));if(row){row.status=v[0];row.exit_code=v[1];row.truncated=v[2];row.publication_id=v[3];row.workspace_state=v[4];row.result_ciphertext=v[5];row.result_iv=v[6];}
    }else if(sql.includes("UPDATE sandbox_computers SET state='recovery_required'")){
      this.computer={...this.computer,state:"recovery_required",...(sql.includes("active_operation_id=NULL")?{active_operation_id:null}:{})};
    }else if(sql.includes("UPDATE sandbox_artifact_transfers SET status='failed'")){
      const row=this.transfers.get(String(v[2]));if(row){row.status="failed";row.error_code=v[0];row.updated_at=v[1];}
    }else if(sql.includes("UPDATE sandbox_artifact_transfers SET")){
      const assignments=sql.match(/SET (.*?) WHERE/)?.[1]?.split(",").map(part=>part.trim().split("=")[0])??[];
      const row=this.transfers.get(String(v[v.length-1]));if(row){assignments.forEach((name,index)=>{row[name!]=v[index];});}
    }
    return {success:true,meta:{changes}};
  }
  async batch(statements:Statement[]){if(this.failNextBatch){this.failNextBatch=false;throw new Error("simulated D1 unavailable");}const results=[];for(const statement of statements)results.push(await statement.run());return results;}
}

async function setup(input:{enabled?:boolean;state?:string;executionKey?:string;workspace?:boolean;shared?:boolean;workspaceHandler?:(body:Record<string,unknown>)=>Response|Promise<Response>}={}){
  const encrypted=await sealConnection(secret,"tenant-a","user-a","connection-a",JSON.stringify({apiKey:"control-secret",instanceKey:"instance-secret"}));
  const row:Record<string,unknown>={id:"computer-a",tenant_id:"tenant-a",owner_id:"user-a",space_id:input.workspace||input.shared?"space-a":null,project_id:input.workspace?"project-a":null,branch:"main",template_id:"node",template_version:"v1",
    ownership:"customer_owned",filesystem_id:"filesystem-a",filesystem_mode:"snapshot_diff",provider_preference:"agent37",state:input.state??"configured",resources_json:JSON.stringify({cpu:2,memoryMiB:4096,diskGiB:10}),
    idle_timeout_seconds:900,allocation_generation:input.state==="running"?1:0,connection_id:"connection-a",active_operation_id:null,connection_provider:"agent37",connection_ownership:"customer_owned",
    connection_status:"configured_unverified",connection_region:"us",credential_ciphertext:encrypted.ciphertext,credential_iv:encrypted.iv,credential_check_status:"verified",control_plane_verified_at:new Date().toISOString(),
    execution_key_check_status:input.executionKey??(input.state==="running"?"verified":"not_checked"),template_digest:digest,template_constraints_json:JSON.stringify({provider:"agent37",region:"us",instanceType:"default",capabilities:["exec","files"],resources:[{cpu:2,memoryMiB:4096,minDiskGiB:2,maxDiskGiB:12}]}),
    template_capabilities_json:'["exec","files"]',template_status:"verified",template_valid_until:new Date(Date.now()+24*60*60_000).toISOString()};
  const db=new RuntimeDb(row);
  if(input.state==="running")db.allocation={id:"allocation-a",computer_id:"computer-a",connection_id:"connection-a",provider:"agent37",external_id:"ab12cd34ef",generation:1,status:"active",image_digest:digest};
  const workspaceOperations:string[]=[];
  const workspaceBinding=input.workspace||input.shared?{fetch:async(request:Request)=>{
    if(new URL(request.url).pathname==="/internal/workspaces/erasure-check")return Response.json({erased:false});
    const body=await request.json() as {operation?:string;stageId?:string};
    if(body.operation)workspaceOperations.push(body.operation);
    if(input.workspaceHandler)return input.workspaceHandler(body as Record<string,unknown>);
    if(body.operation==="stage")return Response.json({stageId:body.stageId,status:"staged"});
    return Response.json({error_code:"unexpected_workspace_operation"},{status:500});
  }}:undefined;
  const token=await mintInternalToken(secret,"tenant-a"),env={PLATFORM_DB:db as unknown as D1Database,PLATFORM_SECRET:secret,AGENT37_RUNTIME_ENABLED:input.enabled===false?"false":"true",
    ...(workspaceBinding?{AGENTS_WORKER:workspaceBinding as unknown as Fetcher}:{})};
  const send=(path:string,method:string,body?:string,headers:Record<string,string>={})=>app.fetch(new Request(`https://sandbox.test${path}`,{method,headers:{"content-type":"application/json","x-naelao-tenant-id":"tenant-a","x-naelao-user-id":"user-a","x-naelao-role":"owner","x-naelao-internal-token":token,...headers},...(body===undefined?{}:{body})}),env as never);
  return{db,send,workspaceOperations};
}

describe("Agent37 runtime caller",()=>{
  afterEach(()=>vi.unstubAllGlobals());
  it("fails closed unless rollout is enabled and provider billing was explicitly accepted",async()=>{
    const disabled=await setup({enabled:false});
    expect(await (await disabled.send("/providers","GET")).json()).toMatchObject({providers:expect.arrayContaining([expect.objectContaining({id:"agent37",status:"gated",reasonCode:"agent37_runtime_rollout_disabled"})])});
    expect((await disabled.send("/computers/computer-a/start","POST","{}",{"idempotency-key":"start-disabled"})).status).toBe(503);
    const admitted=await setup();
    expect(await (await admitted.send("/providers","GET")).json()).toMatchObject({providers:expect.arrayContaining([expect.objectContaining({id:"agent37",status:"customer_owned_connection_required",reasonCode:"customer_owned_connection_and_verified_template_required"})])});
    expect((await admitted.send("/computers/computer-a/start","POST","{}",{"idempotency-key":"start-no-consent"})).status).toBe(428);
  });

  it("rejects a missing start idempotency key and malformed start JSON before any provider call",async()=>{
    const f=await setup(),dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});
    vi.stubGlobal("fetch",dispatch as typeof fetch);

    const missingKey=await f.send("/computers/computer-a/start","POST","{}");
    const malformed=await f.send("/computers/computer-a/start","POST","{",{"idempotency-key":"start-invalid-json"});

    expect(missingKey.status).toBe(400);
    expect(await missingKey.json()).toMatchObject({error_code:"idempotency_key_required"});
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({error_code:"invalid_start_request"});
    expect(f.db.operations.size).toBe(0);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    {connectionId: "invalid connection", status: 400, code: "invalid_provider_connection"},
    {connectionId: "connection-b", status: 409, code: "provider_connection_conflict"},
  ])("rejects $code without changing the bound connection or dispatching", async ({connectionId,status,code})=>{
    const f=await setup();
    const dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});
    vi.stubGlobal("fetch",dispatch as typeof fetch);
    const write=vi.spyOn(f.db,"run");
    const batch=vi.spyOn(f.db,"batch");

    const response=await f.send("/computers/computer-a/start","POST",JSON.stringify({connectionId,providerBillingConsent:true}),
      {"idempotency-key":"start-connection-validation"});

    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({error_code:code});
    expect(f.db.computer.connection_id).toBe("connection-a");
    expect(f.db.operations.size).toBe(0);
    expect(write).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    {status: "intent", executionKey: "verified", state: "running", code: "allocation_reconciliation_required"},
    {status: "unknown", executionKey: "verified", state: "running", code: "allocation_reconciliation_required"},
    {status: "error", executionKey: "verified", state: "running", code: "allocation_reconciliation_required"},
    {status: "active", executionKey: "not_checked", state: "running", code: "allocation_recovery_required"},
    {status: "active", executionKey: "verified", state: "recovery_required", code: "allocation_recovery_required"},
    {status: "sleeping", executionKey: "not_checked", state: "sleeping", code: "agent37_execution_key_not_verified"},
  ])("does not start a $status allocation in $state with $executionKey",async({status,executionKey,state,code})=>{
    const f=await setup({state:"running",executionKey});
    const dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});
    f.db.computer={...f.db.computer,state};
    if (!f.db.allocation) throw new Error("expected synthetic running allocation");
    f.db.allocation = { ...f.db.allocation, status };
    vi.stubGlobal("fetch",dispatch as typeof fetch);
    const write=vi.spyOn(f.db,"run");
    const batch=vi.spyOn(f.db,"batch");

    const response=await f.send("/computers/computer-a/start","POST",JSON.stringify({providerBillingConsent:true}),
      {"idempotency-key":"start-allocation-guard"});

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:code});
    expect(f.db.computer.state).toBe(state);
    expect(f.db.allocation?.status).toBe(status);
    expect(f.db.operations.size).toBe(0);
    expect(write).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("returns the same completed receipt when an already-running computer is started twice",async()=>{
    const f=await setup({state:"running"});
    const dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});
    vi.stubGlobal("fetch",dispatch as typeof fetch);
    const write=vi.spyOn(f.db,"run");
    const batch=vi.spyOn(f.db,"batch");
    const headers={"idempotency-key":"active-start-replay"};
    // No billing consent is needed: this request must not start or wake another allocation.
    const first=await f.send("/computers/computer-a/start","POST","{}",headers);
    const receipt=await first.json();
    const repeated=await f.send("/computers/computer-a/start","POST","{}",headers);

    expect(first.status).toBe(200);
    expect(receipt).toMatchObject({operation:{id:expect.any(String),type:"start",status:"complete",
      result:{computerId:"computer-a",state:"running",allocationGeneration:1}}});
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toEqual({operation:{...(receipt as {operation: Record<string,unknown>}).operation,errorCode:null}});
    expect(f.db.operations.size).toBe(1);
    expect(f.db.allocation).toMatchObject({id:"allocation-a",generation:1,status:"active"});
    expect(write).toHaveBeenCalledTimes(1);
    expect(batch).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  const scopedRuntimeRoutes = [
    ["start", "{}", "computer_not_found"],
    ["sleep", "{}", "computer_not_found"],
    ["operations/operation-a/reconcile", '{"confirm":true}', "computer_not_found"],
    ["agentport-share", '{"capabilities":["agent37.exec"]}', "agent37_verified_customer_connection_required"],
    ["agentport-revoke", "{}", "agent37_verified_customer_connection_required"],
    ["executions", '{"command":"printf ok"}', "computer_not_found"],
    ["executions/execution-a/reconcile", "{}", "computer_not_found"],
    ["artifacts", '{"direction":"import","paths":["report.txt"]}', "computer_not_found"],
    ["artifact-transfers/transfer-a/reconcile", "{}", "computer_not_found"],
    ["artifact-transfers/transfer-a/publish", "{}", "computer_not_found"],
  ] as const;

  it.each(scopedRuntimeRoutes)("%s denies a different signed tenant and owner before runtime side effects", async (suffix, body, code) => {
    const f = await setup();
    const write = vi.spyOn(f.db, "run");
    const batch = vi.spyOn(f.db, "batch");
    const read = vi.spyOn(f.db, "first");
    const dispatch = vi.fn(async () => { throw new Error("unexpected runtime dispatch"); });
    vi.stubGlobal("fetch", dispatch);
    const initial = structuredClone(f.db.computer);
    for (const [tenant, owner] of [["tenant-b", "user-a"], ["tenant-a", "user-b"]] as const) {
      const response = await f.send(`/computers/computer-a/${suffix}`, "POST", body, {
        "idempotency-key": "foreign-computer",
        "x-naelao-tenant-id": tenant,
        "x-naelao-user-id": owner,
        "x-naelao-internal-token": await mintInternalToken(secret, tenant),
      });
      expect(response.status).toBe(code === "computer_not_found" ? 404 : 409);
      expect(await response.json()).toMatchObject({ error_code: code });
    }
    expect(read.mock.calls.map(([sql, values]) => {
      expect(sql).toContain("c.id=? AND c.tenant_id=? AND c.owner_id=?");
      return values;
    })).toEqual([["computer-a", "tenant-b", "user-a"], ["computer-a", "tenant-a", "user-b"]]);
    expect(f.db.computer).toEqual(initial);
    expect(f.db.operations.size + f.db.executions.size + f.db.transfers.size + f.db.deletions.size).toBe(0);
    expect(f.db.allocation).toBeNull();
    expect(write).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    { path: "executions", record: "executions" as const, valid: { command: "printf ok" }, changed: { command: "printf other" } },
    { path: "artifacts", record: "transfers" as const, valid: { direction: "import", paths: ["report.txt"] }, changed: { direction: "import", paths: ["other.txt"] } },
  ])("$path rejects a changed payload under a previously journaled key without effects", async ({ path, record, valid, changed }) => {
    const f = await setup({ state: "running", workspace: true });
    const bytes = new TextEncoder().encode(JSON.stringify(valid));
    const payloadHash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
      .map(b => b.toString(16).padStart(2, "0")).join("");
    const saved = { id: "previous", computer_id: "computer-a", idempotency_key: "prior-key", payload_hash: payloadHash, status: "running" };
    f.db[record].set(saved.id, { ...saved });
    const write = vi.spyOn(f.db, "run");
    const batch = vi.spyOn(f.db, "batch");
    const dispatch = vi.fn(async () => { throw new Error("unexpected runtime dispatch"); });
    vi.stubGlobal("fetch", dispatch);
    const response = await f.send(`/computers/computer-a/${path}`, "POST", JSON.stringify(changed), { "idempotency-key": "prior-key" });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: "idempotency_conflict" });
    expect([...f.db[record].values()]).toEqual([saved]);
    expect(f.workspaceOperations).toEqual([]);
    expect(write).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    { path: "start", body: "{}", patch: { connection_region: "eu" }, status: 409, code: "agent37_connection_region_mismatch" },
    { path: "sleep", body: "{}", patch: { resources_json: '{"cpu":40,"memoryMiB":4096,"diskGiB":10}' }, status: 409, code: "agent37_resource_profile_not_admitted" },
    { path: "start", body: "{}", patch: { template_status: "disabled" }, status: 409, code: "agent37_template_not_currently_verified" },
    { path: "sleep", body: "{}", patch: { template_capabilities_json: '["exec"]' }, status: 409, code: "agent37_template_capability_mismatch" },
    { path: "start", body: "{}", patch: { template_constraints_json: "{" }, status: 409, code: "agent37_template_constraints_invalid" },
    { path: "sleep", body: "{}", patch: { credential_ciphertext: null }, status: 409, code: "agent37_customer_connection_required" },
    { path: "sleep", body: "{}", patch: { control_plane_verified_at: null }, status: 409, code: "agent37_control_plane_credentials_need_verification" },
    { path: "start", body: "{}", patch: { ownership: "managed" }, status: 409, code: "agent37_customer_owned_computer_required" },
    { path: "executions", body: "{", status: 400, code: "invalid_execution_request" },
    { path: "executions", body: '{"command":"printf ok","timeoutMs":100}', status: 400, code: "invalid_execution_timeout" },
    { path: "executions", body: '{"command":"printf ok","environment":{"1":"bad"}}', status: 400, code: "invalid_execution_environment" },
    { path: "executions/execution-a/reconcile", body: "{}", status: 404, code: "execution_not_found" },
    { path: "operations/operation-a/reconcile", body: "{", status: 400, code: "invalid_reconciliation_request" },
    { path: "operations/operation-a/reconcile", body: '{"confirm":true}', status: 404, code: "operation_not_found" },
    { path: "artifacts", body: "{", status: 400, code: "invalid_artifact_transfer", workspace: true },
    { path: "artifacts", body: '{"direction":"import","paths":[""]}', status: 400, code: "invalid_artifact_path", workspace: true },
    { path: "artifacts", body: '{"direction":"import","paths":["notes.txt","notes.txt"]}', status: 400, code: "invalid_artifact_path_set", workspace: true },
    { path: "artifacts", body: '{"direction":"import","paths":["notes.txt"]}', status: 503, code: "workspace_coordinator_unavailable" },
    { path: "artifact-transfers/transfer-a/reconcile", body: "{}", status: 404, code: "artifact_transfer_not_found" },
    { path: "artifact-transfers/transfer-a/publish", body: "{}", status: 404, code: "artifact_transfer_not_found" },
  ] satisfies Array<{ path: string; body: string; status: number; code: string; workspace?: boolean; patch?: Record<string, unknown> }>)(
    "$path rejects $code before a provider or write",
    async ({ path, body, status, code, workspace, patch }) => {
      const f = await setup(workspace ? { state: "running", workspace } : { state: "running" });
      Object.assign(f.db.computer, patch);
      const initial = { computer: structuredClone(f.db.computer), allocation: structuredClone(f.db.allocation) };
      const dispatch = vi.fn(async () => { throw new Error("unexpected runtime dispatch"); });
      const write = vi.spyOn(f.db, "run");
      const batch = vi.spyOn(f.db, "batch");
      vi.stubGlobal("fetch", dispatch);
      const response = await f.send(`/computers/computer-a/${path}`, "POST", body, { "idempotency-key": "input-validation" });
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ error_code: code });
      expect({ computer: f.db.computer, allocation: f.db.allocation }).toEqual(initial);
      expect(f.db.operations.size + f.db.executions.size + f.db.transfers.size + f.db.deletions.size).toBe(0);
      expect(f.workspaceOperations).toEqual([]);
      expect(write).not.toHaveBeenCalled();
      expect(batch).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
    },
  );

  it.each([
    { suffix: "executions/execution-a/reconcile", record: "executions", seed: { status: "pending" }, code: "execution_not_reconcilable" },
    { suffix: "executions/execution-a/reconcile", record: "executions",
      seed: { status: "running", request_ciphertext: "fixture", request_iv: "fixture", recovery_after: "2000-01-01T00:00:00.000Z" },
      code: "agent37_named_execution_replay_window_expired" },
    { suffix: "executions/execution-a/reconcile", record: "executions",
      seed: { status: "running", request_ciphertext: "fixture", request_iv: "fixture", recovery_after: new Date(Date.now() + 60_000).toISOString(),
        allocation_id: "old-allocation", allocation_generation: 0 },
      code: "execution_allocation_changed" },
    { suffix: "artifact-transfers/transfer-a/reconcile", record: "transfers", seed: { status: "pending" },
      code: "artifact_transfer_not_reconcilable" },
    { suffix: "artifact-transfers/transfer-a/reconcile", record: "transfers",
      seed: { status: "indeterminate", allocation_id: "old-allocation", allocation_generation: 0 },
      code: "artifact_transfer_allocation_changed" },
    { suffix: "artifact-transfers/transfer-a/publish", record: "transfers",
      seed: { status: "running", direction: "stage_output" },
      code: "artifact_transfer_not_publishable" },
  ] as const)("$suffix leaves its existing journal unchanged on $code", async ({ suffix, record, seed, code }) => {
    const f = await setup({ state: "running" });
    const id = record === "executions" ? "execution-a" : "transfer-a";
    const receipt = { id, tenant_id: "tenant-a", owner_id: "user-a", computer_id: "computer-a", ...seed };
    f.db[record].set(id, { ...receipt });
    const dispatch = vi.fn(async () => { throw new Error("unexpected runtime dispatch"); });
    vi.stubGlobal("fetch", dispatch);
    const write = vi.spyOn(f.db, "run");
    const batch = vi.spyOn(f.db, "batch");
    const originalComputer = structuredClone(f.db.computer);
    const originalAllocation = structuredClone(f.db.allocation);
    const response = await f.send(`/computers/computer-a/${suffix}`, "POST", "{}");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error_code: code });
    expect([...f.db[record].values()]).toEqual([receipt]);
    expect(f.db.computer).toEqual(originalComputer);
    expect(f.db.allocation).toEqual(originalAllocation);
    expect(write).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("D19.8.8: publishing an artifact transfer records who asked", async () => {
    const f = await setup({ state: "running" });
    f.db.transfers.set("transfer-a", { id: "transfer-a", tenant_id: "tenant-a", owner_id: "user-a", computer_id: "computer-a", status: "published" });
    const write = vi.spyOn(f.db, "run");
    expect((await f.send("/computers/computer-a/artifact-transfers/transfer-a/publish", "POST", "{}")).status).toBe(200);
    expect(write).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO audit_log"), expect.arrayContaining(["user-a", "transfer-a", "publish", "tenant-a"]));
  });

  it("journals an allocation, verifies both credential planes and deduplicates create",async()=>{
    const f=await setup(),requests:string[]=[];
    const fetcher=vi.fn(async(input:URL|RequestInfo,init?:RequestInit)=>{
      const url=String(input),method=init?.method??"GET";requests.push(`${method} ${url}`);
      if(url==="https://api.agent37.com/v1/instances"&&method==="POST")return Response.json({id:"ab12cd34ef",image_digest:digest},{status:201});
      if(url==="https://api.agent37.com/v1/instances/ab12cd34ef")return Response.json({id:"ab12cd34ef",status:"running",image_digest:digest});
      if(url==="https://ab12cd34ef.agent37.app/v1/files")return Response.json({path:"/home/node",entries:[],truncated:false});
      return Response.json({}, {status:404});
    }) as typeof fetch;
    vi.stubGlobal("fetch",fetcher);
    const headers={"idempotency-key":"start-a"},body=JSON.stringify({providerBillingConsent:true});
    const first=await f.send("/computers/computer-a/start","POST",body,headers);
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({operation:{status:"complete",result:{state:"running",billingModel:"customer_owned_agent37_account"}}});
    const second=await f.send("/computers/computer-a/start","POST",body,headers);
    expect(second.status).toBe(200);
    expect(requests.filter(value=>value.startsWith("POST https://api.agent37.com/v1/instances"))).toHaveLength(1);
    expect(f.db.computer.state).toBe("running");
    expect(f.db.computer.execution_key_check_status).toBe("verified");
  });

  it.each([
    {action:"start",state:"sleeping",beforeAllocation:"sleeping",observed:"running",terminal:"active"},
    {action:"sleep",state:"running",beforeAllocation:"active",observed:"sleeping",terminal:"sleeping"},
  ] as const)("completes $action and replays without another provider request",async({action,state,beforeAllocation,observed,terminal})=>{
    const f=await setup({state:"running"});
    f.db.computer={...f.db.computer,state};
    if (!f.db.allocation) throw new Error("expected synthetic running allocation");
    f.db.allocation = { ...f.db.allocation, status: beforeAllocation };
    const requests:string[]=[];
    const instance="https://api.agent37.com/v1/instances/ab12cd34ef";
    vi.stubGlobal("fetch",vi.fn(async (input:URL|RequestInfo,init?:RequestInit)=>{
      const method=init?.method??"GET";
      const url=String(input);
      requests.push(`${method} ${url}`);
      if(method==="POST"&&url===`${instance}/${action}`)return Response.json({});
      if(method==="GET"&&url===instance)return Response.json({status:observed});
      throw new Error("unexpected provider dispatch");
    }));
    const path=`/computers/computer-a/${action}`;
    const headers={"idempotency-key":`terminal-${action}`};
    const first=await f.send(path,"POST","{}",headers);
    expect(first.status).toBe(200);
    const {operation}=await first.json() as {operation:Record<string,unknown>};
    expect(operation).toMatchObject({id:expect.any(String),type:action,status:"complete",
      result:{computerId:"computer-a",state:observed,allocationGeneration:1}});
    const write=vi.spyOn(f.db,"run");
    const batch=vi.spyOn(f.db,"batch");
    const replay=await f.send(path,"POST","{}",headers);

    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({operation:{...operation,errorCode:null}});
    expect(f.db.computer).toMatchObject({state:observed,active_operation_id:null});
    expect(f.db.allocation).toMatchObject({id:"allocation-a",generation:1,status:terminal});
    expect(f.db.operations.size).toBe(1);
    expect(requests).toEqual([`POST ${instance}/${action}`,`GET ${instance}`]);
    expect(write).not.toHaveBeenCalled();
    expect(batch).not.toHaveBeenCalled();
  });

  it("rejects reuse of a start idempotency key for sleep without another provider call",async()=>{
    const f=await setup(),requests:string[]=[];
    const fetcher=vi.fn(async(input:URL|RequestInfo,init?:RequestInit)=>{
      const url=String(input),method=init?.method??"GET";requests.push(`${method} ${url}`);
      if(url==="https://api.agent37.com/v1/instances"&&method==="POST")return Response.json({id:"ab12cd34ef",image_digest:digest},{status:201});
      if(url==="https://api.agent37.com/v1/instances/ab12cd34ef")return Response.json({id:"ab12cd34ef",status:"running",image_digest:digest});
      if(url==="https://ab12cd34ef.agent37.app/v1/files")return Response.json({path:"/home/node",entries:[],truncated:false});
      return Response.json({}, {status:404});
    }) as typeof fetch;
    vi.stubGlobal("fetch",fetcher);
    const headers={"idempotency-key":"start-reused-for-sleep"};
    const started=await f.send("/computers/computer-a/start","POST",JSON.stringify({providerBillingConsent:true}),headers);
    expect(started.status).toBe(201);
    const callsAfterStart=requests.length;

    const sleep=await f.send("/computers/computer-a/sleep","POST","{}",headers);

    expect(sleep.status).toBe(409);
    expect(await sleep.json()).toMatchObject({error_code:"idempotency_conflict"});
    expect(requests).toHaveLength(callsAfterStart);
    expect(f.db.operations.size).toBe(1);
    expect(f.db.computer.state).toBe("running");
  });

  it.each([
    {action:"start",priorAllocationStatus:"sleeping",observedState:"running",targetState:"running"},
    {action:"sleep",priorAllocationStatus:"active",observedState:"sleeping",targetState:"sleeping"},
  ] as const)("reconciles an indeterminate $action through owner-confirmed provider inspection only",async({action,priorAllocationStatus,observedState,targetState})=>{
    const f=await setup({state:"running"}),operationId=`op-transition-${action}`;
    f.db.computer={...f.db.computer,state:"recovery_required",active_operation_id:operationId};
    f.db.allocation={...f.db.allocation!,status:priorAllocationStatus,operation_id:"op-original-create"};
    f.db.operations.set(`tenant-a:transition-${action}`,{id:operationId,tenant_id:"tenant-a",computer_id:"computer-a",operation:action,
      idempotency_key:`transition-${action}`,payload_hash:"hash",status:"indeterminate",generation:1,error_code:"agent37_transition_outcome_unknown"});
    const requests:string[]=[];
    vi.stubGlobal("fetch",vi.fn(async(input:URL|RequestInfo,init?:RequestInit)=>{
      const method=init?.method??"GET";requests.push(`${method} ${String(input)}`);
      return Response.json({id:"ab12cd34ef",status:observedState,image_digest:digest});
    }) as typeof fetch);

    const response=await f.send(`/computers/computer-a/operations/${operationId}/reconcile`,"POST",JSON.stringify({confirm:true}));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({operation:{id:operationId,type:action,status:"complete",result:{state:targetState,actionReplayed:false}}});
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatch(/^GET https:\/\/api\.agent37\.com\/v1\/instances\/ab12cd34ef$/);
    expect(f.db.computer).toMatchObject({state:targetState,active_operation_id:null});
    expect(f.db.allocation).toMatchObject({status:targetState==="running"?"active":"sleeping"});
    expect([...f.db.operations.values()].find(row=>row.id===operationId)).toMatchObject({status:"complete"});

    const replay=await f.send(`/computers/computer-a/operations/${operationId}/reconcile`,"POST",JSON.stringify({confirm:true}));
    expect(replay.status).toBe(409);
    expect(await replay.json()).toMatchObject({error_code:"transition_not_reconcilable"});
    expect(requests).toHaveLength(1);
    expect(f.db.computer).toMatchObject({state:targetState,active_operation_id:null});
  });

  it("keeps an indeterminate transition unresolved when provider state does not match",async()=>{
    const f=await setup({state:"running"}),operationId="op-transition-start";
    f.db.computer={...f.db.computer,state:"recovery_required",active_operation_id:operationId};
    f.db.allocation={...f.db.allocation!,status:"sleeping",operation_id:"op-original-create"};
    f.db.operations.set("tenant-a:transition-start",{id:operationId,tenant_id:"tenant-a",computer_id:"computer-a",operation:"start",
      idempotency_key:"transition-start",payload_hash:"hash",status:"indeterminate",generation:1,error_code:"agent37_transition_outcome_unknown"});
    const fetcher=vi.fn(async()=>Response.json({id:"ab12cd34ef",status:"sleeping",image_digest:digest}));
    vi.stubGlobal("fetch",fetcher as typeof fetch);

    const response=await f.send(`/computers/computer-a/operations/${operationId}/reconcile`,"POST",JSON.stringify({confirm:true}));

    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({operation:{id:operationId,status:"indeterminate",observedState:"sleeping",actionReplayed:false}});
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(f.db.computer).toMatchObject({state:"recovery_required",active_operation_id:operationId});
    expect(f.db.allocation).toMatchObject({status:"sleeping"});
    expect([...f.db.operations.values()].find(row=>row.id===operationId)).toMatchObject({status:"indeterminate"});
  });

  it("requires owner role and explicit confirmation before inspecting a transition",async()=>{
    const f=await setup({state:"running"}),operationId="op-transition-owner";
    f.db.computer={...f.db.computer,state:"recovery_required",active_operation_id:operationId};
    f.db.allocation={...f.db.allocation!,status:"active",operation_id:"op-original-create"};
    f.db.operations.set("tenant-a:transition-owner",{id:operationId,tenant_id:"tenant-a",computer_id:"computer-a",operation:"sleep",
      idempotency_key:"transition-owner",payload_hash:"hash",status:"indeterminate",generation:1,error_code:"agent37_transition_outcome_unknown"});
    const fetcher=vi.fn(async()=>Response.json({id:"ab12cd34ef",status:"sleeping",image_digest:digest}));
    vi.stubGlobal("fetch",fetcher as typeof fetch);

    const inventory=await f.send("/computers","GET");
    expect(await inventory.json()).toMatchObject({computers:[{id:"computer-a",state:"recovery_required",activeOperationId:operationId,
      activeOperationType:"sleep",activeOperationStatus:"indeterminate"}]});

    const nonOwner=await f.send(`/computers/computer-a/operations/${operationId}/reconcile`,"POST",JSON.stringify({confirm:true}),{"x-naelao-role":"editor"});
    const unconfirmed=await f.send(`/computers/computer-a/operations/${operationId}/reconcile`,"POST",JSON.stringify({confirm:false}));

    expect(nonOwner.status).toBe(403);
    expect(unconfirmed.status).toBe(428);
    expect(fetcher).not.toHaveBeenCalled();
    expect(f.db.computer).toMatchObject({state:"recovery_required",active_operation_id:operationId});
  });

  it("denies viewer access to artifact-transfer reconciliation without dispatch",async()=>{
    const f=await setup({state:"running",workspace:true});
    f.db.transfers.set("xfer-viewer-reconcile",{id:"xfer-viewer-reconcile",tenant_id:"tenant-a",owner_id:"user-a",computer_id:"computer-a",
      allocation_id:"allocation-a",allocation_generation:1,direction:"stage_output",status:"indeterminate",request_json:JSON.stringify({paths:["artifact.txt"]})});
    const dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});
    vi.stubGlobal("fetch",dispatch as typeof fetch);

    const response=await f.send("/computers/computer-a/artifact-transfers/xfer-viewer-reconcile/reconcile","POST",undefined,{"x-naelao-role":"viewer"});

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({error_code:"forbidden"});
    expect(f.db.transfers.get("xfer-viewer-reconcile")?.status).toBe("indeterminate");
    expect(f.workspaceOperations).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("denies viewer access to execution reconciliation before replay dispatch",async()=>{
    const f=await setup({state:"running"});
    const dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});
    vi.stubGlobal("fetch",dispatch as typeof fetch);

    const response=await f.send("/computers/computer-a/executions/execution-viewer/reconcile","POST",undefined,{"x-naelao-role":"viewer"});

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({error_code:"forbidden"});
    expect(f.db.executions.size).toBe(0);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("denies viewer access to artifact transfer creation before journaling",async()=>{
    const f=await setup({state:"running",workspace:true});
    const dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});
    vi.stubGlobal("fetch",dispatch as typeof fetch);

    const response=await f.send("/computers/computer-a/artifacts","POST",JSON.stringify({direction:"import",paths:["input.txt"]}),
      {"idempotency-key":"viewer-artifact-import","x-naelao-role":"viewer"});

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({error_code:"forbidden"});
    expect(f.db.transfers.size).toBe(0);
    expect(f.workspaceOperations).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("denies viewer access to artifact publication before workspace publication",async()=>{
    const f=await setup({state:"running",workspace:true});
    const dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});
    vi.stubGlobal("fetch",dispatch as typeof fetch);

    const response=await f.send("/computers/computer-a/artifact-transfers/xfer-viewer-publish/publish","POST",undefined,{"x-naelao-role":"viewer"});

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({error_code:"forbidden"});
    expect(f.db.transfers.size).toBe(0);
    expect(f.workspaceOperations).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("denies viewer access to computer start before billing consent or journaling",async()=>{
    const f=await setup();
    const dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});
    vi.stubGlobal("fetch",dispatch as typeof fetch);

    const response=await f.send("/computers/computer-a/start","POST",JSON.stringify({providerBillingConsent:true}),
      {"idempotency-key":"viewer-start","x-naelao-role":"viewer"});

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({error_code:"forbidden"});
    expect(f.db.operations.size).toBe(0);
    expect(f.db.computer.state).toBe("configured");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("denies viewer access to computer sleep before journaling or provider dispatch",async()=>{
    const f=await setup({state:"running"});
    const dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});
    vi.stubGlobal("fetch",dispatch as typeof fetch);

    const response=await f.send("/computers/computer-a/sleep","POST","{}",
      {"idempotency-key":"viewer-sleep","x-naelao-role":"viewer"});

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({error_code:"forbidden"});
    expect(f.db.operations.size).toBe(0);
    expect(f.db.computer.state).toBe("running");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("does not sleep a shared Space computer while another bot account has an active command",async()=>{
    const f=await setup({state:"running",shared:true});
    f.db.spaceConfig={productConfig:{computer:{accounts:2}}};
    f.db.executions.set("execution-other-bot",{id:"execution-other-bot",computer_id:"computer-a",status:"running",
      account:await projectAccountName("tenant-a","space-a","project-busy"),recovery_after:new Date(Date.now()+60_000).toISOString()});
    const dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});
    vi.stubGlobal("fetch",dispatch as typeof fetch);

    const response=await f.send("/computers/computer-a/sleep","POST","{}",{
      "idempotency-key":"shared-sleep-busy","x-naelao-project-id":"project-sleeper",
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"shared_computer_in_use"});
    expect(f.db.operations.size).toBe(0);
    expect(f.db.computer.state).toBe("running");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("refuses sleep for a computer without an active allocation before provider dispatch",async()=>{
    const f=await setup(),dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});
    vi.stubGlobal("fetch",dispatch as typeof fetch);

    const response=await f.send("/computers/computer-a/sleep","POST","{}",{"idempotency-key":"sleep-not-running"});

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"computer_not_running"});
    expect(f.db.operations.size).toBe(0);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("rejects transition reconciliation if allocation generation changes during inspection",async()=>{
    const f=await setup({state:"running"}),operationId="op-transition-sleep";
    f.db.computer={...f.db.computer,state:"recovery_required",active_operation_id:operationId};
    f.db.allocation={...f.db.allocation!,status:"active",operation_id:"op-original-create"};
    f.db.operations.set("tenant-a:transition-sleep",{id:operationId,tenant_id:"tenant-a",computer_id:"computer-a",operation:"sleep",
      idempotency_key:"transition-sleep",payload_hash:"hash",status:"indeterminate",generation:1,error_code:"agent37_transition_outcome_unknown"});
    vi.stubGlobal("fetch",vi.fn(async()=>{
      f.db.computer={...f.db.computer,allocation_generation:2};
      return Response.json({id:"ab12cd34ef",status:"sleeping",image_digest:digest});
    }) as typeof fetch);

    const response=await f.send(`/computers/computer-a/operations/${operationId}/reconcile`,"POST",JSON.stringify({confirm:true}));

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"transition_reconciliation_fence_changed"});
    expect(f.db.computer).toMatchObject({state:"recovery_required",active_operation_id:operationId,allocation_generation:2});
    expect([...f.db.operations.values()].find(row=>row.id===operationId)).toMatchObject({status:"indeterminate"});
  });

  it("does not dispatch a paid provider create when the durable D1 admission batch fails",async()=>{
    const f=await setup(),provider=vi.fn(async()=>Response.json({id:"must-not-exist",image_digest:digest},{status:201}));
    f.db.failNextBatch=true;
    vi.stubGlobal("fetch",provider as typeof fetch);

    const response=await f.send("/computers/computer-a/start","POST",JSON.stringify({providerBillingConsent:true}),{"idempotency-key":"start-d1-failure"});

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({error_code:"agent37_operation_journal_failed"});
    expect(provider).not.toHaveBeenCalled();
    expect(f.db.allocation).toBeNull();
    expect(f.db.computer.state).toBe("configured");
  });

  it("queues provider cleanup when the customer revokes the connection during allocation",async()=>{
    const f=await setup();
    const fetcher=vi.fn(async(input:URL|RequestInfo,init?:RequestInit)=>{
      const url=String(input),method=init?.method??"GET";
      if(url==="https://api.agent37.com/v1/instances"&&method==="POST"){
        f.db.connectionStatus="revoked";
        return Response.json({id:"ab12cd34ef",image_digest:digest},{status:201});
      }
      return Response.json({}, {status:404});
    }) as typeof fetch;
    vi.stubGlobal("fetch",fetcher);

    const response=await f.send("/computers/computer-a/start","POST",JSON.stringify({providerBillingConsent:true}),{"idempotency-key":"start-revoked"});

    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({operation:{status:"failed",errorCode:"agent37_connection_revoked_during_create",cleanup:"queued"}});
    expect(f.db.deletions.size).toBe(1);
    expect([...f.db.deletions.values()][0]).toMatchObject({external_id:"ab12cd34ef",status:"pending"});
    expect(f.db.computer.state).toBe("deleting");
    expect(f.db.operations.get("tenant-a:start-revoked")?.status).toBe("failed");
  });

  it("encrypts execution receipts and reuses Agent37's stable execution name after a timeout",async()=>{
    const f=await setup({state:"running"}),names:string[]=[];let execCalls=0;
    const fetcher=vi.fn(async(input:URL|RequestInfo,init?:RequestInit)=>{
      const url=String(input);
      if(url.endsWith("/exec")){execCalls++;names.push(String(JSON.parse(String(init?.body)).name));if(execCalls===1)return Response.json({error:"try_again"},{status:504});return Response.json({exit_code:0,stdout:"done",stderr:"",truncated:false});}
      return Response.json({}, {status:404});
    }) as typeof fetch;
    vi.stubGlobal("fetch",fetcher);
    const body=JSON.stringify({command:"printf",args:["%s","done"],timeoutMs:5000});
    const first=await f.send("/computers/computer-a/executions","POST",body,{"idempotency-key":"exec-a"});
    const result=await first.json() as {execution:{id:string;status:string}};
    expect(first.status).toBe(202);expect(result.execution.status).toBe("indeterminate");
    const row=f.db.executions.get(result.execution.id)!;
    expect(row.result_ciphertext).toEqual(expect.any(String));
    expect(row.request_ciphertext).toEqual(expect.any(String));
    const reconciled=await f.send(`/computers/computer-a/executions/${result.execution.id}/reconcile`,"POST");
    expect(reconciled.status).toBe(200);
    expect(await reconciled.json()).toMatchObject({execution:{id:result.execution.id,status:"succeeded",stdout:"done"}});
    expect(execCalls).toBe(2);expect(names[0]).toBe(names[1]);

    const replay=await f.send(`/computers/computer-a/executions/${result.execution.id}/reconcile`,"POST");
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({execution:{id:result.execution.id,status:"succeeded",stdout:"done"}});
    expect(execCalls).toBe(2);
  });

  it("denies viewer execution before recording or dispatching a command",async()=>{
    const f=await setup({state:"running"});
    const dispatch=vi.fn(async()=>{throw new Error("unexpected Agent37 dispatch");});
    vi.stubGlobal("fetch",dispatch as typeof fetch);
    const response=await f.send("/computers/computer-a/executions","POST",JSON.stringify({command:"printf",args:["safe"],timeoutMs:1000}),
      {"idempotency-key":"viewer-execution","x-naelao-role":"viewer"});
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({error_code:"forbidden"});
    expect(f.db.executions.size).toBe(0);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("reconciles a lost artifact stage response through its durable stage id and source hash",async()=>{
    const f=await setup({state:"running",workspace:true}),bytes=new TextEncoder().encode("data");
    const hash=[...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(value=>value.toString(16).padStart(2,"0")).join("");
    f.db.transfers.set("xfer-a",{id:"xfer-a",tenant_id:"tenant-a",owner_id:"user-a",computer_id:"computer-a",allocation_id:"allocation-a",allocation_generation:1,
      direction:"stage_output",idempotency_key:"artifact-a",status:"indeterminate",workspace_session_id:"ws_12345678-1234-1234-1234-123456789012",workspace_fence:2,
      base_revision:9,stage_id:"agent37-xfer-a",request_json:JSON.stringify({paths:["artifact.txt"],publish:false}),
      receipt_json:JSON.stringify({direction:"stage_output",sourceRevision:9,allocationId:"allocation-a",allocationGeneration:1,imageDigest:digest,stageId:"agent37-xfer-a",
        files:[{path:"artifact.txt",sha256:hash,size:4,contentType:"text/plain; charset=utf-8",expectedHash:null,executable:false}]}),error_code:"artifact_stage_response_lost"});
    vi.stubGlobal("fetch",vi.fn(async(input:URL|RequestInfo,init?:RequestInit)=>{
      const url=new URL(String(input)),method=init?.method??"GET";
      if(url.hostname==="ab12cd34ef.agent37.app"&&url.pathname==="/v1/files"&&method==="GET"){
        const path=url.searchParams.get("path");
        return Response.json({path,entries:path==="/home/node/workspace"?[{name:"artifact.txt",path:"/home/node/workspace/artifact.txt",type:"file",size:4,modified:1}]:[],truncated:false});
      }
      if(url.hostname==="ab12cd34ef.agent37.app"&&url.pathname==="/v1/files/content"&&method==="GET")return new Response(bytes,{headers:{"content-length":"4"}});
      return Response.json({error:"unexpected_provider_request"},{status:404});
    }) as typeof fetch);
    const before=f.db.transfers.get("xfer-a")!.status;
    expect(before).toBe("indeterminate");
    const response=await f.send("/computers/computer-a/artifact-transfers/xfer-a/reconcile","POST");
    expect(response.status, await response.clone().text()).toBe(200);
    expect(await response.json()).toMatchObject({transfer:{id:"xfer-a",status:"staged",receipt:{stageId:"agent37-xfer-a"}}});
    expect(f.db.transfers.get("xfer-a")!.status).toBe("staged");
    expect(f.workspaceOperations).toEqual(["stage"]);
  });

  it("replays a completed artifact reconciliation from its receipt without workspace or provider access",async()=>{
    const f=await setup();
    f.db.transfers.set("xfer-complete",{id:"xfer-complete",tenant_id:"tenant-a",owner_id:"user-a",computer_id:"computer-a",
      direction:"import",status:"complete",receipt_json:JSON.stringify({sourceRevision:12,files:[{path:"input.txt",sha256:"a".repeat(64)}]}),error_code:null});
    const dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});
    vi.stubGlobal("fetch",dispatch as typeof fetch);

    const response=await f.send("/computers/computer-a/artifact-transfers/xfer-complete/reconcile","POST");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({transfer:{id:"xfer-complete",status:"complete",receipt:{sourceRevision:12}}});
    expect(f.workspaceOperations).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("replays a staged artifact transfer without another workspace or provider dispatch",async()=>{
    const f=await setup({state:"running",workspace:true});
    const body=JSON.stringify({direction:"stage_output",paths:["artifact.txt"],publish:false});
    const payloadHash=[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(body)))]
      .map(value=>value.toString(16).padStart(2,"0")).join("");
    f.db.transfers.set("xfer-replay",{id:"xfer-replay",tenant_id:"tenant-a",owner_id:"user-a",computer_id:"computer-a",
      allocation_id:"allocation-a",allocation_generation:1,direction:"stage_output",idempotency_key:"artifact-replay",payload_hash:payloadHash,
      status:"staged",receipt_json:JSON.stringify({direction:"stage_output",stageId:"agent37-xfer-replay"}),error_code:null});
    const dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});
    vi.stubGlobal("fetch",dispatch as typeof fetch);

    const response=await f.send("/computers/computer-a/artifacts","POST",body,{"idempotency-key":"artifact-replay"});

    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({transfer:{id:"xfer-replay",status:"staged",receipt:{stageId:"agent37-xfer-replay"}}});
    expect(f.workspaceOperations).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("reads an artifact-transfer receipt only through its matching tenant owner and computer",async()=>{
    const f=await setup();
    f.db.transfers.set("xfer-read",{id:"xfer-read",tenant_id:"tenant-a",owner_id:"user-a",computer_id:"computer-a",direction:"stage_output",
      status:"staged",receipt_json:JSON.stringify({stageId:"agent37-xfer-read"}),error_code:null});

    const owned=await f.send("/computers/computer-a/artifact-transfers/xfer-read","GET");

    expect(owned.status).toBe(200);
    expect(await owned.json()).toMatchObject({transfer:{id:"xfer-read",status:"staged",receipt:{stageId:"agent37-xfer-read"}}});
    expect(await f.send("/computers/computer-a/artifact-transfers/xfer-read","GET",undefined,{"x-naelao-user-id":"user-b"})).toMatchObject({status:404});
    expect(await f.send("/computers/computer-b/artifact-transfers/xfer-read","GET")).toMatchObject({status:404});
    f.db.workspaceErased=true;
    expect(await f.send("/computers/computer-a/artifact-transfers/xfer-read","GET")).toMatchObject({status:404});
  });

  it("replays a published artifact receipt without another workspace or provider dispatch",async()=>{
    const f=await setup({state:"running",workspace:true});
    f.db.transfers.set("xfer-published",{id:"xfer-published",tenant_id:"tenant-a",owner_id:"user-a",computer_id:"computer-a",
      allocation_id:"allocation-a",allocation_generation:1,direction:"stage_output",status:"published",
      receipt_json:JSON.stringify({stageId:"agent37-xfer-published",publicationId:"publication-a",status:"published"})});
    const dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});
    vi.stubGlobal("fetch",dispatch as typeof fetch);

    const response=await f.send("/computers/computer-a/artifact-transfers/xfer-published/publish","POST");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({transfer:{id:"xfer-published",status:"published",receipt:{publicationId:"publication-a"}}});
    expect(f.workspaceOperations).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("publishes a staged artifact through the scoped workspace binding and persists its receipt",async()=>{
    const workspaceRequests:Record<string,unknown>[]=[];
    const f=await setup({state:"running",workspace:true,workspaceHandler:async body=>{
      workspaceRequests.push(body);
      if(body.operation==="publish")return Response.json({publication:{id:"publication-new",status:"published"}});
      return Response.json({status:"closed"});
    }});
    f.db.transfers.set("xfer-staged-publish",{id:"xfer-staged-publish",tenant_id:"tenant-a",owner_id:"user-a",computer_id:"computer-a",
      allocation_id:"allocation-a",allocation_generation:1,direction:"stage_output",status:"staged",
      workspace_session_id:"ws_12345678-1234-1234-1234-123456789012",workspace_fence:2,base_revision:9,stage_id:"stage-a",
      receipt_json:JSON.stringify({direction:"stage_output",stageId:"stage-a"})});
    const network=vi.fn(async()=>{throw new Error("unexpected external fetch");});
    vi.stubGlobal("fetch",network as typeof fetch);

    const response=await f.send("/computers/computer-a/artifact-transfers/xfer-staged-publish/publish","POST");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({transfer:{id:"xfer-staged-publish",status:"published",receipt:{stageId:"stage-a",publicationId:"publication-new"}}});
    expect(f.db.transfers.get("xfer-staged-publish")).toMatchObject({status:"published"});
    expect(workspaceRequests.map(request=>request.operation)).toEqual(["publish","close"]);
    expect(workspaceRequests[0]).toMatchObject({sessionId:"ws_12345678-1234-1234-1234-123456789012",stageId:"stage-a",
      baseRevision:9,fence:2,allocationGeneration:1,idempotencyKey:"agent37-artifact:xfer-staged-publish"});
    expect(network).not.toHaveBeenCalled();
  });

  it("refuses artifact publication when the staged transfer is bound to an older allocation",async()=>{
    const f=await setup({state:"running",workspace:true});
    f.db.transfers.set("xfer-stale",{id:"xfer-stale",tenant_id:"tenant-a",owner_id:"user-a",computer_id:"computer-a",
      allocation_id:"allocation-old",allocation_generation:0,direction:"stage_output",status:"staged",workspace_session_id:"ws_12345678-1234-1234-1234-123456789012",
      workspace_fence:2,base_revision:9,stage_id:"agent37-stage-stale",receipt_json:null});

    const response=await f.send("/computers/computer-a/artifact-transfers/xfer-stale/publish","POST");

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"artifact_transfer_allocation_changed"});
    expect(f.workspaceOperations).toEqual([]);
    expect(f.db.transfers.get("xfer-stale")).toMatchObject({status:"staged",allocation_id:"allocation-old"});
  });

  it("stops a selected-file import when the owner revokes Agent37 during transfer",async()=>{
    const bytes=new TextEncoder().encode("selected input"),hash=[...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(value=>value.toString(16).padStart(2,"0")).join("");
    const f=await setup({state:"running",workspace:true,workspaceHandler:async(body)=>{
      if(body.operation==="open")return Response.json({session:{id:"ws_12345678-1234-1234-1234-123456789012",fence:2}});
      if(body.operation==="snapshot")return Response.json({session:{baseRevision:9,allocationGeneration:1},entries:[{path:"input.txt",sha256:hash,size:bytes.byteLength,executable:false,contentType:"text/plain; charset=utf-8"}]});
      if(body.operation==="content")return new Response(bytes,{headers:{"content-length":String(bytes.byteLength),"x-content-sha256":hash,"x-executable":"false","content-type":"text/plain; charset=utf-8"}});
      return Response.json({status:"closed"});
    }});
    const requests:string[]=[];
    vi.stubGlobal("fetch",vi.fn(async(input:URL|RequestInfo,init?:RequestInit)=>{
      const url=new URL(String(input)),method=init?.method??"GET";requests.push(`${method} ${url.href}`);
      if(url.hostname==="sandbox.agent37.app"&&url.pathname.endsWith("/exec")){
        f.db.connectionStatus="revoked";
        return Response.json({exit_code:0,stdout:"",stderr:"",truncated:false});
      }
      return Response.json({error:"unexpected_provider_request"},{status:404});
    }) as typeof fetch);

    const response=await f.send("/computers/computer-a/artifacts","POST",JSON.stringify({direction:"import",paths:["input.txt"]}),{"idempotency-key":"import-revoke"});

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"agent37_customer_connection_required"});
    expect(requests.some(value=>value.startsWith("PUT "))).toBe(false);
    expect([...f.db.transfers.values()][0]).toMatchObject({status:"failed",error_code:"agent37_customer_connection_required"});
  });

  describe("the Space's shared computer",()=>{
    const execBody=(cwd?:string)=>JSON.stringify({command:"node",args:["app.js"],timeoutMs:5000,...(cwd?{cwd}:{}),environment:{API_TOKEN:"t"}});
    function stubExec(sent:Array<Record<string,unknown>>,status=200){
      vi.stubGlobal("fetch",vi.fn(async(input:URL|RequestInfo,init?:RequestInit)=>{
        if(String(input).endsWith("/exec")){sent.push(JSON.parse(String(init?.body)));return status===200?Response.json({exit_code:0,stdout:"ok",stderr:"",truncated:false}):Response.json({error:"slow"},{status});}
        return Response.json({},{status:404});
      }) as typeof fetch);
    }
    it("runs each project's command as that project's own account, inside its home folder",async()=>{
      const f=await setup({state:"running",shared:true}),sent:Array<Record<string,unknown>>=[];stubExec(sent);
      const response=await f.send("/computers/computer-a/executions","POST",execBody("repo"),{"idempotency-key":"shared-a","x-naelao-project-id":"project-a"});
      expect(response.status).toBe(200);
      const argv=JSON.stringify(sent[0]);
      expect(argv).toMatch(/naelao-account/);expect(argv).toMatch(/nb_[a-f0-9]{12}/);expect(argv).toMatch(/\/home\/nb_[a-f0-9]{12}\/repo/);
      const row=[...f.db.executions.values()][0]!;expect(row.account).toMatch(/^nb_[a-f0-9]{12}$/);
      expect(await (await f.send("/computers/computer-a/executions","POST",execBody("/etc"),{"idempotency-key":"shared-b","x-naelao-project-id":"project-a"})).json()).toMatchObject({error_code:"shared_computer_cwd_outside_home"});
      expect((await f.send("/computers/computer-a/executions","POST",execBody(),{"idempotency-key":"shared-c"})).status).toBe(400);
    });
    it("lets only as many project bots work at once as the Space allows",async()=>{
      const f=await setup({state:"running",shared:true}),sent:Array<Record<string,unknown>>=[];stubExec(sent,504);
      f.db.spaceConfig={productConfig:{computer:{profile:"standard-2",accounts:1}}};
      expect((await f.send("/computers/computer-a/executions","POST",execBody(),{"idempotency-key":"busy-a","x-naelao-project-id":"project-a"})).status).toBe(202);
      expect((await f.send("/computers/computer-a/executions","POST",execBody(),{"idempotency-key":"busy-a2","x-naelao-project-id":"project-a"})).status).toBe(202);
      const refused=await f.send("/computers/computer-a/executions","POST",execBody(),{"idempotency-key":"busy-b","x-naelao-project-id":"project-b"});
      expect(refused.status).toBe(429);expect(await refused.json()).toMatchObject({error_code:"shared_computer_busy",busy:1,limit:1});
      f.db.spaceConfig={productConfig:{computer:{profile:"standard-2",accounts:2}}};
      expect((await f.send("/computers/computer-a/executions","POST",execBody(),{"idempotency-key":"busy-b2","x-naelao-project-id":"project-b"})).status).toBe(202);
    });
    it("sends a project with its own computer away, and keeps the same request id from replaying another project's result",async()=>{
      const f=await setup({state:"running",shared:true}),sent:Array<Record<string,unknown>>=[];stubExec(sent);
      f.db.spaceConfig={productConfig:{computer:{accounts:2,dedicatedProjects:["project-own"]}}};
      expect(await (await f.send("/computers/computer-a/executions","POST",execBody(),{"idempotency-key":"own","x-naelao-project-id":"project-own"})).json()).toMatchObject({error_code:"project_uses_own_computer"});
      expect((await f.send("/computers/computer-a/executions","POST",execBody(),{"idempotency-key":"same","x-naelao-project-id":"project-a"})).status).toBe(200);
      expect(await (await f.send("/computers/computer-a/executions","POST",execBody(),{"idempotency-key":"same","x-naelao-project-id":"project-b"})).json()).toMatchObject({error_code:"idempotency_conflict"});
    });
    it("refuses selected-file transfers on the shared computer",async()=>{
      const f=await setup({state:"running",shared:true});
      expect(await (await f.send("/computers/computer-a/artifacts","POST",JSON.stringify({direction:"import",paths:["a.txt"]}),{"idempotency-key":"xfer","x-naelao-project-id":"project-a"})).json())
        .toMatchObject({error_code:"shared_computer_artifact_transfer_unsupported"});
    });
  });
});

describe("Agent37 start/sleep journal and provider outcome branches",()=>{
  afterEach(()=>vi.unstubAllGlobals());
  const instance="https://api.agent37.com/v1/instances/ab12cd34ef";
  const transitions=[
    {action:"start",state:"sleeping",allocationStatus:"sleeping",target:"running"},
    {action:"sleep",state:"running",allocationStatus:"active",target:"sleeping"},
  ] as const;
  async function transitionFixture(action:"start"|"sleep"){
    const spec=transitions.find(item=>item.action===action)!;
    const f=await setup({state:"running"});
    f.db.computer={...f.db.computer,state:spec.state};
    f.db.allocation={...f.db.allocation!,status:spec.allocationStatus};
    return {f,spec};
  }
  const operationFor=(f:Awaited<ReturnType<typeof setup>>,key:string)=>f.db.operations.get(`tenant-a:${key}`);

  it.each(transitions)("$action reports computer_state_conflict and marks its journal row conflicted when another transition holds the computer",async({action})=>{
    const {f,spec}=await transitionFixture(action);
    f.db.computer={...f.db.computer,active_operation_id:"op-in-flight"};
    const dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});
    vi.stubGlobal("fetch",dispatch as typeof fetch);

    const response=await f.send(`/computers/computer-a/${action}`,"POST","{}",{"idempotency-key":`race-${action}`});

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"computer_state_conflict"});
    // The reservation insert is journaled, then fenced as conflicted rather than left pending.
    expect(operationFor(f,`race-${action}`)).toMatchObject({operation:action,status:"conflicted",error_code:"computer_state_conflict"});
    expect(f.db.computer).toMatchObject({state:spec.state,active_operation_id:"op-in-flight"});
    expect(f.db.allocation).toMatchObject({status:spec.allocationStatus,generation:1});
    expect(dispatch).not.toHaveBeenCalled();

    // A replay of the same key returns the stored conflicted receipt without a second reservation.
    const replay=await f.send(`/computers/computer-a/${action}`,"POST","{}",{"idempotency-key":`race-${action}`});
    expect(replay.status).toBe(202);
    expect(await replay.json()).toMatchObject({operation:{type:action,status:"conflicted",errorCode:"computer_state_conflict"}});
    expect(f.db.operations.size).toBe(1);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each(transitions)("$action returns operation_journal_conflict without dispatch when the reservation batch fails",async({action})=>{
    const {f,spec}=await transitionFixture(action);
    f.db.failNextBatch=true;
    const dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});
    vi.stubGlobal("fetch",dispatch as typeof fetch);

    const response=await f.send(`/computers/computer-a/${action}`,"POST","{}",{"idempotency-key":`journal-${action}`});

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"operation_journal_conflict"});
    expect(f.db.operations.size).toBe(0);
    expect(f.db.computer).toMatchObject({state:spec.state,active_operation_id:null});
    expect(f.db.allocation).toMatchObject({status:spec.allocationStatus});
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each(transitions)("$action returns operation_claim_lost without dispatch when its pending row is claimed elsewhere",async({action})=>{
    const {f}=await transitionFixture(action);
    f.db.loseNextClaim=true;
    const dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});
    vi.stubGlobal("fetch",dispatch as typeof fetch);

    const response=await f.send(`/computers/computer-a/${action}`,"POST","{}",{"idempotency-key":`claim-${action}`});

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"operation_claim_lost"});
    expect(operationFor(f,`claim-${action}`)).toMatchObject({status:"pending"});
    expect(dispatch).not.toHaveBeenCalled();
  });

  const outcomes=[
    {name:"provider HTTP 500",post:500,observed:null,code:"agent37_http_500"},
    {name:"provider HTTP 402",post:402,observed:null,code:"agent37_http_402"},
    {name:"provider HTTP 400",post:400,observed:null,code:"agent37_http_400"},
    {name:"network failure",post:"throw",observed:null,code:"agent37_transition_outcome_unknown"},
    {name:"accepted request but unchanged provider state",post:200,observed:"unchanged",code:"agent37_transition_outcome_unknown"},
    {name:"accepted request but provider inspect failure",post:200,observed:503,code:"agent37_http_503"},
  ] as const;
  const cases=transitions.flatMap(transition=>outcomes.map(outcome=>({...transition,...outcome})));

  it.each(cases)("$action journals $name as indeterminate ($code) and fences the computer for owner reconciliation",async({action,state,allocationStatus,post,observed,code})=>{
    const {f}=await transitionFixture(action);
    const requests:string[]=[];
    vi.stubGlobal("fetch",vi.fn(async(input:URL|RequestInfo,init?:RequestInit)=>{
      const method=init?.method??"GET",url=String(input);requests.push(`${method} ${url}`);
      if(method==="POST"&&url===`${instance}/${action}`){
        if(post==="throw")throw new TypeError("network connection lost");
        return Response.json({},{status:post});
      }
      if(method==="GET"&&url===instance){
        if(typeof observed==="number")return Response.json({},{status:observed});
        return Response.json({status:state});
      }
      throw new Error("unexpected provider dispatch");
    }) as typeof fetch);

    const response=await f.send(`/computers/computer-a/${action}`,"POST","{}",{"idempotency-key":`outcome-${action}`});

    expect(response.status).toBe(202);
    const body=await response.json() as {operation:{id:string}};
    expect(body).toMatchObject({operation:{id:expect.any(String),type:action,status:"indeterminate",errorCode:code}});
    // Even provider 4xx codes are not treated as no-effect for transitions: the owner must confirm.
    expect(operationFor(f,`outcome-${action}`)).toMatchObject({id:body.operation.id,operation:action,status:"indeterminate",error_code:code});
    expect(f.db.computer).toMatchObject({state:"recovery_required",active_operation_id:body.operation.id});
    expect(f.db.allocation).toMatchObject({id:"allocation-a",status:allocationStatus,generation:1});
    expect(requests[0]).toBe(`POST ${instance}/${action}`);
    expect(requests.filter(request=>request.startsWith("POST"))).toHaveLength(1);

    // Replaying the key returns the journaled indeterminate receipt without another provider request.
    const before=requests.length;
    const replay=await f.send(`/computers/computer-a/${action}`,"POST","{}",{"idempotency-key":`outcome-${action}`});
    expect(replay.status).toBe(202);
    expect(await replay.json()).toMatchObject({operation:{id:body.operation.id,status:"indeterminate",errorCode:code}});
    expect(requests).toHaveLength(before);

    // A fresh key cannot start another transition while the computer awaits reconciliation.
    const fresh=await f.send(`/computers/computer-a/${action}`,"POST","{}",{"idempotency-key":`outcome-${action}-fresh`});
    expect(fresh.status).toBe(409);
    expect(requests).toHaveLength(before);
  });
});

describe("Agent37 first start provider failure branches",()=>{
  afterEach(()=>vi.unstubAllGlobals());
  const startBody=JSON.stringify({providerBillingConsent:true});

  it.each([
    {status:400,code:"agent37_http_400"},
    {status:402,code:"agent37_http_402"},
  ])("releases the journaled create on known no-effect $code and lets a new key retry",async({status,code})=>{
    const f=await setup();
    const fetcher=vi.fn(async()=>Response.json({error:"refused"},{status}));
    vi.stubGlobal("fetch",fetcher as typeof fetch);

    const response=await f.send("/computers/computer-a/start","POST",startBody,{"idempotency-key":`refused-${status}`});

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({error_code:"agent37_create_refused"});
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(f.db.operations.get(`tenant-a:refused-${status}`)).toMatchObject({status:"failed",error_code:code});
    expect(f.db.allocation).toMatchObject({status:"error",external_id:null,generation:1});
    expect(f.db.computer).toMatchObject({state:"configured",active_operation_id:null});
    expect(f.db.deletions.size).toBe(0);
  });

  it.each([
    {name:"provider HTTP 500",respond:()=>Response.json({},{status:500}),code:"agent37_http_500"},
    {name:"network failure",respond:()=>{throw new TypeError("socket hang up");},code:"agent37_create_outcome_unknown"},
    {name:"malformed instance id",respond:()=>Response.json({id:"NOT-VALID"},{status:201}),code:"agent37_invalid_instance_response"},
  ])("journals $name as indeterminate and requires read-only reconciliation",async({respond,code})=>{
    const f=await setup();
    const fetcher=vi.fn(async()=>respond());
    vi.stubGlobal("fetch",fetcher as typeof fetch);

    const response=await f.send("/computers/computer-a/start","POST",startBody,{"idempotency-key":"create-unknown"});

    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({operation:{type:"start",status:"indeterminate",errorCode:code,reconciliation:"read_only_provider_discovery"}});
    expect(f.db.operations.get("tenant-a:create-unknown")).toMatchObject({status:"indeterminate",error_code:code});
    expect(f.db.allocation).toMatchObject({status:"unknown",external_id:null});
    expect(f.db.computer).toMatchObject({state:"recovery_required"});
    expect(fetcher).toHaveBeenCalledTimes(1);

    const replay=await f.send("/computers/computer-a/start","POST",startBody,{"idempotency-key":"create-unknown"});
    expect(replay.status).toBe(202);
    expect(await replay.json()).toMatchObject({operation:{status:"indeterminate",errorCode:code}});
    const fresh=await f.send("/computers/computer-a/start","POST",startBody,{"idempotency-key":"create-unknown-fresh"});
    expect(fresh.status).toBe(409);
    expect(await fresh.json()).toMatchObject({error_code:"allocation_reconciliation_required"});
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("fails admission and keeps the allocation reachable when the provider image digest does not match",async()=>{
    const f=await setup(),requests:string[]=[];
    vi.stubGlobal("fetch",vi.fn(async(input:URL|RequestInfo,init?:RequestInit)=>{
      const url=String(input),method=init?.method??"GET";requests.push(`${method} ${url}`);
      if(url==="https://api.agent37.com/v1/instances"&&method==="POST")return Response.json({id:"ab12cd34ef"},{status:201});
      if(url==="https://api.agent37.com/v1/instances/ab12cd34ef")return Response.json({id:"ab12cd34ef",status:"running",image_digest:`sha256:${"b".repeat(64)}`});
      throw new Error("unexpected provider dispatch");
    }) as typeof fetch);

    const response=await f.send("/computers/computer-a/start","POST",startBody,{"idempotency-key":"digest-mismatch"});

    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({operation:{status:"failed",errorCode:"agent37_image_digest_unconfirmed",allocation:{generation:1,externalId:"ab12cd34ef"}}});
    expect(f.db.operations.get("tenant-a:digest-mismatch")).toMatchObject({status:"failed",error_code:"agent37_image_digest_unconfirmed"});
    expect(f.db.computer).toMatchObject({state:"recovery_required",active_operation_id:null});
    expect(f.db.allocation).toMatchObject({external_id:"ab12cd34ef",status:"active",image_digest:`sha256:${"b".repeat(64)}`});
    expect(f.db.computer.execution_key_check_status).toBe("not_checked");
    // The instance plane is never contacted with the execution key for an unadmitted image.
    expect(requests.some(request=>request.includes(".agent37.app/"))).toBe(false);
  });

  it("records a failed execution-key check without exposing the key and fails admission",async()=>{
    const f=await setup();
    vi.stubGlobal("fetch",vi.fn(async(input:URL|RequestInfo,init?:RequestInit)=>{
      const url=String(input),method=init?.method??"GET";
      if(url==="https://api.agent37.com/v1/instances"&&method==="POST")return Response.json({id:"ab12cd34ef",image_digest:digest},{status:201});
      if(url==="https://api.agent37.com/v1/instances/ab12cd34ef")return Response.json({id:"ab12cd34ef",status:"running",image_digest:digest});
      if(url.startsWith("https://ab12cd34ef.agent37.app/"))return Response.json({error:"unauthorized"},{status:401});
      throw new Error("unexpected provider dispatch");
    }) as typeof fetch);

    const response=await f.send("/computers/computer-a/start","POST",startBody,{"idempotency-key":"key-check-failed"});

    expect(response.status).toBe(202);
    const text=await response.text();
    expect(JSON.parse(text)).toMatchObject({operation:{status:"failed",errorCode:"agent37_execution_key_check_failed",allocation:{externalId:"ab12cd34ef"}}});
    expect(text).not.toContain("instance-secret");
    expect(text).not.toContain("control-secret");
    expect(f.db.computer).toMatchObject({execution_key_check_status:"failed",state:"recovery_required",active_operation_id:null});
    expect(String(f.db.computer.execution_key_check_error_code)).toMatch(/^agent37_/);
    expect(f.db.operations.get("tenant-a:key-check-failed")).toMatchObject({status:"failed",error_code:"agent37_execution_key_check_failed"});
    expect(f.db.allocation).toMatchObject({external_id:"ab12cd34ef",status:"active"});
  });

  it("returns operation_claim_lost without a paid create when the journaled start is claimed elsewhere",async()=>{
    const f=await setup();
    f.db.loseNextClaim=true;
    const fetcher=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});
    vi.stubGlobal("fetch",fetcher as typeof fetch);

    const response=await f.send("/computers/computer-a/start","POST",startBody,{"idempotency-key":"create-claim-lost"});

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"operation_claim_lost"});
    expect(f.db.operations.get("tenant-a:create-claim-lost")).toMatchObject({status:"pending"});
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("Agent37 transition reconciliation refusal and race branches",()=>{
  afterEach(()=>vi.unstubAllGlobals());
  const operationId="op-transition-x";
  async function reconcileFixture(input:{operation?:string;status?:string;allocationStatus?:string}={}){
    const operation=input.operation??"sleep";
    const f=await setup({state:"running"});
    f.db.computer={...f.db.computer,state:"recovery_required",active_operation_id:operationId};
    f.db.allocation={...f.db.allocation!,status:input.allocationStatus??(operation==="start"?"sleeping":"active"),operation_id:"op-original-create"};
    f.db.operations.set("tenant-a:transition-x",{id:operationId,tenant_id:"tenant-a",computer_id:"computer-a",operation,
      idempotency_key:"transition-x",payload_hash:"hash",status:input.status??"indeterminate",generation:1,error_code:"agent37_transition_outcome_unknown"});
    return f;
  }
  const reconcile=(f:Awaited<ReturnType<typeof setup>>,id=operationId)=>
    f.send(`/computers/computer-a/operations/${id}/reconcile`,"POST",JSON.stringify({confirm:true}));
  const noDispatch=()=>{const dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});vi.stubGlobal("fetch",dispatch as typeof fetch);return dispatch;};

  it("returns operation_not_found for an unknown operation id without inspecting the provider",async()=>{
    const f=await reconcileFixture(),dispatch=noDispatch();
    const response=await reconcile(f,"op-missing");
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({error_code:"operation_not_found"});
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    {operation:"sleep",status:"complete"},
    {operation:"sleep",status:"failed"},
    {operation:"sleep",status:"pending"},
    {operation:"sleep",status:"running"},
    {operation:"sleep",status:"conflicted"},
    {operation:"start",status:"complete"},
    {operation:"delete",status:"indeterminate"},
    {operation:"execute",status:"indeterminate"},
  ])("refuses a $status $operation operation as transition_not_reconcilable before provider inspection",async({operation,status})=>{
    const f=await reconcileFixture({operation,status}),dispatch=noDispatch();
    const before=structuredClone(f.db.computer);
    const response=await reconcile(f);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"transition_not_reconcilable"});
    expect(f.db.computer).toEqual(before);
    expect(f.db.operations.get("tenant-a:transition-x")).toMatchObject({status});
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    {name:"computer is no longer in recovery",patch:{state:"running"}},
    {name:"another operation holds the computer",patch:{active_operation_id:"op-other"}},
    {name:"allocation generation advanced",patch:{allocation_generation:2}},
  ])("refuses with transition_reconciliation_fence_changed when the $name",async({patch})=>{
    const f=await reconcileFixture(),dispatch=noDispatch();
    f.db.computer={...f.db.computer,...patch};
    const response=await reconcile(f);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"transition_reconciliation_fence_changed"});
    expect(f.db.operations.get("tenant-a:transition-x")).toMatchObject({status:"indeterminate"});
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    {name:"allocation already moved to the target state",patch:{status:"sleeping"}},
    {name:"allocation was created by this operation",patch:{operation_id:operationId}},
    {name:"allocation belongs to another connection",patch:{connection_id:"connection-b"}},
    {name:"allocation has no provider identity",patch:{external_id:null}},
    {name:"allocation image digest differs from the template",patch:{image_digest:`sha256:${"c".repeat(64)}`}},
    {name:"allocation is missing",patch:null},
  ])("refuses with transition_allocation_fence_changed when the $name",async({patch})=>{
    const f=await reconcileFixture(),dispatch=noDispatch();
    f.db.allocation=patch===null?null:{...f.db.allocation!,...patch};
    const response=await reconcile(f);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"transition_allocation_fence_changed"});
    expect(f.db.computer).toMatchObject({state:"recovery_required",active_operation_id:operationId});
    expect(f.db.operations.get("tenant-a:transition-x")).toMatchObject({status:"indeterminate"});
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("requires a verified execution key before inspecting a transition",async()=>{
    const f=await reconcileFixture(),dispatch=noDispatch();
    f.db.computer={...f.db.computer,execution_key_check_status:"failed"};
    const response=await reconcile(f);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"agent37_execution_key_not_verified"});
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    {name:"provider HTTP 503",respond:()=>Response.json({},{status:503}),code:"agent37_http_503"},
    {name:"network failure",respond:()=>{throw new TypeError("fetch failed");},code:"agent37_transition_inspection_unavailable"},
  ])("keeps the transition indeterminate when inspection fails with $name",async({respond,code})=>{
    const f=await reconcileFixture();
    const fetcher=vi.fn(async(_input:URL|RequestInfo,init?:RequestInit)=>{expect(init?.method??"GET").toBe("GET");return respond();});
    vi.stubGlobal("fetch",fetcher as typeof fetch);
    const response=await reconcile(f);
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({operation:{id:operationId,status:"indeterminate",errorCode:code,actionReplayed:false}});
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(f.db.computer).toMatchObject({state:"recovery_required",active_operation_id:operationId});
    expect(f.db.allocation).toMatchObject({status:"active"});
    expect(f.db.operations.get("tenant-a:transition-x")).toMatchObject({status:"indeterminate"});
  });

  it.each([
    {name:"the owner revokes the connection",mutate:(f:Awaited<ReturnType<typeof setup>>)=>{f.db.connectionStatus="revoked";}},
    {name:"another operation takes the computer",mutate:(f:Awaited<ReturnType<typeof setup>>)=>{f.db.computer={...f.db.computer,active_operation_id:"op-other"};}},
    {name:"the computer leaves recovery",mutate:(f:Awaited<ReturnType<typeof setup>>)=>{f.db.computer={...f.db.computer,state:"deleting"};}},
    {name:"the operation is resolved elsewhere",mutate:(f:Awaited<ReturnType<typeof setup>>)=>{f.db.operations.get("tenant-a:transition-x")!.status="complete";}},
    {name:"the allocation status changes",mutate:(f:Awaited<ReturnType<typeof setup>>)=>{f.db.allocation={...f.db.allocation!,status:"sleeping"};}},
    {name:"the allocation is replaced",mutate:(f:Awaited<ReturnType<typeof setup>>)=>{f.db.allocation={...f.db.allocation!,id:"allocation-b"};}},
    {name:"the allocation image digest changes",mutate:(f:Awaited<ReturnType<typeof setup>>)=>{f.db.allocation={...f.db.allocation!,image_digest:`sha256:${"d".repeat(64)}`};}},
  ])("does not commit a matching inspection when $name during the provider read",async({mutate})=>{
    const f=await reconcileFixture();
    const batch=vi.spyOn(f.db,"batch");
    const fetcher=vi.fn(async()=>{mutate(f);return Response.json({id:"ab12cd34ef",status:"sleeping",image_digest:digest});});
    vi.stubGlobal("fetch",fetcher as typeof fetch);
    const response=await reconcile(f);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"transition_reconciliation_fence_changed"});
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(batch).not.toHaveBeenCalled();
  });
});

describe("Agent37 execution allocation, journal and receipt branches",()=>{
  afterEach(()=>vi.unstubAllGlobals());
  const body=JSON.stringify({command:"printf",args:["ok"],timeoutMs:5000});
  const noDispatch=()=>{const dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});vi.stubGlobal("fetch",dispatch as typeof fetch);return dispatch;};

  it.each([
    {name:"no current allocation",allocation:null,state:"running"},
    {name:"a sleeping allocation",allocation:{status:"sleeping"},state:"running"},
    {name:"an allocation without provider identity",allocation:{external_id:null},state:"running"},
    {name:"an unknown allocation",allocation:{status:"unknown"},state:"running"},
    {name:"a computer in recovery",allocation:{},state:"recovery_required"},
    {name:"a sleeping computer",allocation:{},state:"sleeping"},
  ])("refuses execution on $name before journaling or dispatch",async({allocation,state})=>{
    const f=await setup({state:"running"}),dispatch=noDispatch();
    f.db.allocation=allocation===null?null:{...f.db.allocation!,...allocation};
    f.db.computer={...f.db.computer,state};
    const response=await f.send("/computers/computer-a/executions","POST",body,{"idempotency-key":"exec-guard"});
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"computer_not_running"});
    expect(f.db.executions.size).toBe(0);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("requires a verified execution key before journaling a command",async()=>{
    const f=await setup({state:"running",executionKey:"failed"}),dispatch=noDispatch();
    const response=await f.send("/computers/computer-a/executions","POST",body,{"idempotency-key":"exec-key"});
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"agent37_execution_key_not_verified"});
    expect(f.db.executions.size).toBe(0);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("returns execution_journal_failed without dispatch when the execution journal is unavailable",async()=>{
    const f=await setup({state:"running"}),dispatch=noDispatch();
    const original=f.db.run.bind(f.db);
    vi.spyOn(f.db,"run").mockImplementation((sql:string,values:unknown[])=>{
      if(sql.includes("INSERT INTO sandbox_executions"))throw new Error("simulated D1 unavailable");
      return original(sql,values);
    });
    const response=await f.send("/computers/computer-a/executions","POST",body,{"idempotency-key":"exec-journal-down"});
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({error_code:"execution_journal_failed"});
    expect(f.db.executions.size).toBe(0);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    {name:"the same payload",samePayload:true,status:202,code:null},
    {name:"a different payload",samePayload:false,status:409,code:"idempotency_conflict"},
  ])("resolves a concurrent journal insert for $name without a second dispatch",async({samePayload,status,code})=>{
    const f=await setup({state:"running"}),dispatch=noDispatch();
    const original=f.db.run.bind(f.db);
    vi.spyOn(f.db,"run").mockImplementation((sql:string,values:unknown[])=>{
      if(sql.includes("INSERT INTO sandbox_executions")){
        // Another request with the same key won the unique insert first.
        f.db.executions.set("exec-raced",{id:"exec-raced",computer_id:"computer-a",idempotency_key:"exec-race",
          payload_hash:samePayload?values[5]:"different-hash",status:"running",result_ciphertext:null,result_iv:null});
        throw new Error("UNIQUE constraint failed");
      }
      return original(sql,values);
    });
    const response=await f.send("/computers/computer-a/executions","POST",body,{"idempotency-key":"exec-race"});
    expect(response.status).toBe(status);
    const json=await response.json();
    if(code)expect(json).toMatchObject({error_code:code});
    else expect(json).toEqual({execution:{id:"exec-raced",status:"running"}});
    expect(f.db.executions.size).toBe(1);
    expect(dispatch).not.toHaveBeenCalled();
  });

  async function seedExecution(f:Awaited<ReturnType<typeof setup>>,patch:Record<string,unknown>={}){
    const id="exec-seeded";
    const request=await sealSandboxRecord(secret,"tenant-a","user-a",id,"request",JSON.stringify({command:"printf",args:["ok"],timeoutMs:5000,environment:{}}));
    const row={id,tenant_id:"tenant-a",owner_id:"user-a",computer_id:"computer-a",idempotency_key:"exec-seeded",payload_hash:"hash",status:"indeterminate",
      request_ciphertext:request.ciphertext,request_iv:request.iv,result_ciphertext:null,result_iv:null,provider_execution_name:`naelao-${id}`,
      recovery_after:new Date(Date.now()+60_000).toISOString(),allocation_id:"allocation-a",allocation_generation:1,agentport_agent_id:null,...patch};
    f.db.executions.set(id,row);
    return row;
  }
  const reconcile=(f:Awaited<ReturnType<typeof setup>>,id="exec-seeded")=>f.send(`/computers/computer-a/executions/${id}/reconcile`,"POST");

  it("returns execution_not_found for an unknown execution",async()=>{
    const f=await setup({state:"running"}),dispatch=noDispatch();
    const response=await reconcile(f,"exec-missing");
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({error_code:"execution_not_found"});
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("refuses to replay a request record that cannot be opened for this execution",async()=>{
    const f=await setup({state:"running"}),dispatch=noDispatch();
    // A request sealed for a different execution id must not decrypt here.
    const foreign=await sealSandboxRecord(secret,"tenant-a","user-a","exec-other","request",JSON.stringify({command:"printf",args:["foreign"],timeoutMs:5000,environment:{}}));
    await seedExecution(f,{request_ciphertext:foreign.ciphertext,request_iv:foreign.iv});
    const response=await reconcile(f);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({error_code:"execution_recovery_record_unavailable"});
    expect(f.db.executions.get("exec-seeded")).toMatchObject({status:"indeterminate"});
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    {name:"a missing request record",patch:{request_ciphertext:null}},
    {name:"a missing request iv",patch:{request_iv:null}},
    {name:"an unrecognized status",patch:{status:"queued"}},
  ])("refuses $name as execution_not_reconcilable",async({patch})=>{
    const f=await setup({state:"running"}),dispatch=noDispatch();
    await seedExecution(f,patch);
    const response=await reconcile(f);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"execution_not_reconcilable"});
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    {name:"an expired replay window",patch:{recovery_after:new Date(Date.now()-1000).toISOString()}},
    {name:"a missing replay window",patch:{recovery_after:null}},
  ])("refuses $name before replaying the named execution",async({patch})=>{
    const f=await setup({state:"running"}),dispatch=noDispatch();
    await seedExecution(f,patch);
    const response=await reconcile(f);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"agent37_named_execution_replay_window_expired"});
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    {name:"a replaced allocation",execution:{allocation_id:"allocation-old"},allocation:{}},
    {name:"a newer allocation generation",execution:{},allocation:{generation:2}},
    {name:"a sleeping allocation",execution:{},allocation:{status:"sleeping"}},
  ])("refuses to replay onto $name",async({execution,allocation})=>{
    const f=await setup({state:"running"}),dispatch=noDispatch();
    await seedExecution(f,execution);
    f.db.allocation={...f.db.allocation!,...allocation};
    const response=await reconcile(f);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"execution_allocation_changed"});
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each(["succeeded","failed","cancelled"])("returns execution_result_unavailable for a %s execution whose result receipt is corrupt",async(status)=>{
    const f=await setup({state:"running"}),dispatch=noDispatch();
    const foreign=await sealSandboxRecord(secret,"tenant-b","user-a","exec-seeded","result",JSON.stringify({id:"exec-seeded",status,stdout:"leak"}));
    await seedExecution(f,{status,result_ciphertext:foreign.ciphertext,result_iv:foreign.iv});
    const response=await reconcile(f);
    expect(response.status).toBe(503);
    const text=await response.text();
    expect(JSON.parse(text)).toMatchObject({error_code:"execution_result_unavailable"});
    expect(text).not.toContain("leak");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("returns a status-only receipt for a terminal execution with no stored result",async()=>{
    const f=await setup({state:"running"}),dispatch=noDispatch();
    await seedExecution(f,{status:"failed"});
    const response=await reconcile(f);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({execution:{id:"exec-seeded",status:"failed"}});
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe("Agent37 artifact transfer allocation, receipt and publication branches",()=>{
  afterEach(()=>vi.unstubAllGlobals());
  const sessionId="ws_12345678-1234-1234-1234-123456789012";
  const importBody=JSON.stringify({direction:"import",paths:["report.txt"]});
  const sha=async(text:string)=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text)))].map(value=>value.toString(16).padStart(2,"0")).join("");
  const noDispatch=()=>{const dispatch=vi.fn(async()=>{throw new Error("unexpected provider dispatch");});vi.stubGlobal("fetch",dispatch as typeof fetch);return dispatch;};

  it.each([
    {name:"no current allocation",allocation:null,state:"running",code:"computer_not_running"},
    {name:"a sleeping allocation",allocation:{status:"sleeping"},state:"running",code:"computer_not_running"},
    {name:"a computer in recovery",allocation:{},state:"recovery_required",code:"computer_not_running"},
    {name:"an allocation without an observed image digest",allocation:{image_digest:null},state:"running",code:"allocation_image_digest_unverified"},
    {name:"an allocation running a different image",allocation:{image_digest:`sha256:${"e".repeat(64)}`},state:"running",code:"allocation_image_digest_unverified"},
  ])("refuses a transfer on $name before journaling or workspace access",async({allocation,state,code})=>{
    const f=await setup({state:"running",workspace:true}),dispatch=noDispatch();
    f.db.allocation=allocation===null?null:{...f.db.allocation!,...allocation};
    f.db.computer={...f.db.computer,state};
    const response=await f.send("/computers/computer-a/artifacts","POST",importBody,{"idempotency-key":"xfer-guard"});
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:code});
    expect(f.db.transfers.size).toBe(0);
    expect(f.workspaceOperations).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("returns workspace_coordinator_unavailable before journaling when the workspace binding is absent",async()=>{
    const f=await setup({state:"running"}),dispatch=noDispatch();
    const response=await f.send("/computers/computer-a/artifacts","POST",importBody,{"idempotency-key":"xfer-no-workspace"});
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({error_code:"workspace_coordinator_unavailable"});
    expect(f.db.transfers.size).toBe(0);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("returns artifact_transfer_journal_failed without workspace or provider access when the journal is unavailable",async()=>{
    const f=await setup({state:"running",workspace:true}),dispatch=noDispatch();
    const original=f.db.run.bind(f.db);
    vi.spyOn(f.db,"run").mockImplementation((sql:string,values:unknown[])=>{
      if(sql.includes("INSERT INTO sandbox_artifact_transfers"))throw new Error("simulated D1 unavailable");
      return original(sql,values);
    });
    const response=await f.send("/computers/computer-a/artifacts","POST",importBody,{"idempotency-key":"xfer-journal-down"});
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({error_code:"artifact_transfer_journal_failed"});
    expect(f.db.transfers.size).toBe(0);
    expect(f.workspaceOperations).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  async function seedOutput(f:Awaited<ReturnType<typeof setup>>,patch:Record<string,unknown>={},receiptPatch:Record<string,unknown>={}){
    const hash=await sha("data");
    f.db.transfers.set("xfer-r",{id:"xfer-r",tenant_id:"tenant-a",owner_id:"user-a",computer_id:"computer-a",allocation_id:"allocation-a",allocation_generation:1,
      direction:"stage_output",idempotency_key:"artifact-r",status:"indeterminate",workspace_session_id:sessionId,workspace_fence:2,base_revision:9,stage_id:"agent37-xfer-r",
      request_json:JSON.stringify({paths:["artifact.txt"],publish:false}),
      receipt_json:JSON.stringify({direction:"stage_output",sourceRevision:9,allocationId:"allocation-a",allocationGeneration:1,imageDigest:digest,stageId:"agent37-xfer-r",
        files:[{path:"artifact.txt",sha256:hash,size:4,contentType:"text/plain; charset=utf-8",expectedHash:null,executable:false}],...receiptPatch}),
      error_code:"artifact_stage_response_lost",...patch});
  }
  const reconcile=(f:Awaited<ReturnType<typeof setup>>,id="xfer-r")=>f.send(`/computers/computer-a/artifact-transfers/${id}/reconcile`,"POST");
  const providerFile=(text:string)=>vi.fn(async(input:URL|RequestInfo,init?:RequestInit)=>{
    const url=new URL(String(input)),method=init?.method??"GET";
    if(url.hostname==="ab12cd34ef.agent37.app"&&url.pathname==="/v1/files/content"&&method==="GET"){
      const bytes=new TextEncoder().encode(text);return new Response(bytes,{headers:{"content-length":String(bytes.byteLength)}});
    }
    if(url.hostname==="ab12cd34ef.agent37.app"&&url.pathname==="/v1/files")return Response.json({path:url.searchParams.get("path"),entries:[],truncated:false});
    return Response.json({error:"unexpected_provider_request"},{status:404});
  });

  it("returns artifact_transfer_not_found for an unknown transfer",async()=>{
    const f=await setup({state:"running",workspace:true}),dispatch=noDispatch();
    const response=await reconcile(f,"xfer-missing");
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({error_code:"artifact_transfer_not_found"});
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each(["staged","pending","cancelled"])("refuses a %s transfer as artifact_transfer_not_reconcilable",async(status)=>{
    const f=await setup({state:"running",workspace:true}),dispatch=noDispatch();
    await seedOutput(f,{status});
    const response=await reconcile(f);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"artifact_transfer_not_reconcilable"});
    expect(f.workspaceOperations).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    {name:"a stale image digest",allocation:{image_digest:`sha256:${"f".repeat(64)}`},transfer:{}},
    {name:"a missing image digest",allocation:{image_digest:null},transfer:{}},
    {name:"a replaced allocation",allocation:{},transfer:{allocation_id:"allocation-old"}},
    {name:"an older allocation generation",allocation:{},transfer:{allocation_generation:0}},
  ])("refuses reconciliation on $name",async({allocation,transfer})=>{
    const f=await setup({state:"running",workspace:true}),dispatch=noDispatch();
    await seedOutput(f,transfer);
    f.db.allocation={...f.db.allocation!,...allocation};
    const response=await reconcile(f);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"artifact_transfer_allocation_changed"});
    expect(f.db.transfers.get("xfer-r")).toMatchObject({status:"indeterminate"});
    expect(f.workspaceOperations).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    {name:"malformed request JSON",request:"{"},
    {name:"an empty path list",request:JSON.stringify({paths:[]})},
    {name:"a missing path list",request:JSON.stringify({publish:false})},
    {name:"a path outside the workspace",request:JSON.stringify({paths:["../secrets.txt"]})},
  ])("returns artifact_transfer_request_corrupt for $name before provider access",async({request})=>{
    const f=await setup({state:"running",workspace:true}),dispatch=noDispatch();
    await seedOutput(f,{request_json:request});
    const response=await reconcile(f);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({error_code:"artifact_transfer_request_corrupt"});
    expect(f.db.transfers.get("xfer-r")).toMatchObject({status:"indeterminate"});
    expect(f.workspaceOperations).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    {name:"no workspace session",patch:{workspace_session_id:null}},
    {name:"no stage id",patch:{stage_id:null}},
    {name:"a non-integer fence",patch:{workspace_fence:"2"}},
    {name:"no base revision",patch:{base_revision:null}},
  ])("returns artifact_transfer_journal_incomplete for a saved receipt with $name",async({patch})=>{
    const f=await setup({state:"running",workspace:true}),dispatch=noDispatch();
    await seedOutput(f,patch);
    const response=await reconcile(f);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({error_code:"artifact_transfer_journal_incomplete"});
    expect(f.workspaceOperations).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([
    {name:"a receipt covering a different number of files",receipt:{files:[]}},
    {name:"a receipt file without a hash",receipt:{files:[{path:"artifact.txt",size:4,contentType:"text/plain; charset=utf-8"}]}},
    {name:"a receipt file without a content type",receipt:{files:[{path:"artifact.txt",sha256:"a".repeat(64),size:4}]}},
    {name:"a receipt for a different path",receipt:{files:[{path:"other.txt",sha256:"a".repeat(64),size:4,contentType:"text/plain"}]}},
    {name:"a receipt whose files field is not a list",receipt:{files:"artifact.txt"}},
  ])("returns artifact_transfer_receipt_corrupt for $name without staging",async({receipt})=>{
    const f=await setup({state:"running",workspace:true}),dispatch=noDispatch();
    await seedOutput(f,{},receipt);
    const response=await reconcile(f);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({error_code:"artifact_transfer_receipt_corrupt"});
    expect(f.workspaceOperations).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("keeps a transfer indeterminate when its saved receipt JSON cannot be parsed",async()=>{
    const f=await setup({state:"running",workspace:true}),dispatch=noDispatch();
    await seedOutput(f,{receipt_json:"{not json"});
    const response=await reconcile(f);
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({transfer:{id:"xfer-r",status:"indeterminate",errorCode:"artifact_transfer_outcome_unknown",
      reconcileUrl:"/computers/computer-a/artifact-transfers/xfer-r/reconcile"}});
    expect(f.db.transfers.get("xfer-r")).toMatchObject({status:"indeterminate",error_code:"artifact_transfer_outcome_unknown"});
    expect(f.workspaceOperations).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("returns artifact_transfer_direction_invalid for a saved transfer with an unknown direction",async()=>{
    const f=await setup({state:"running",workspace:true}),dispatch=noDispatch();
    await seedOutput(f,{direction:"export"});
    const response=await reconcile(f);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({error_code:"artifact_transfer_direction_invalid"});
    expect(f.workspaceOperations).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("marks the transfer conflicted when the computer's output changed since the saved receipt",async()=>{
    const f=await setup({state:"running",workspace:true});
    await seedOutput(f);
    const fetcher=providerFile("DATA, edited later");
    vi.stubGlobal("fetch",fetcher as typeof fetch);
    const response=await reconcile(f);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"artifact_output_changed_since_transfer"});
    expect(f.db.transfers.get("xfer-r")).toMatchObject({status:"conflicted",error_code:"artifact_output_changed_since_transfer"});
    expect(f.workspaceOperations).toEqual([]);
    expect(fetcher.mock.calls.every(([,init])=>(init?.method??"GET")==="GET")).toBe(true);
  });

  it("marks an import conflicted and closes the workspace session when the committed source changed",async()=>{
    const bytes=new TextEncoder().encode("input v2"),hash=await sha("input v2");
    const f=await setup({state:"running",workspace:true,workspaceHandler:async(body)=>{
      if(body.operation==="open")return Response.json({session:{id:sessionId,fence:3}});
      if(body.operation==="snapshot")return Response.json({session:{baseRevision:10,allocationGeneration:1},entries:[{path:"input.txt",sha256:hash,size:bytes.byteLength,executable:false,contentType:"text/plain; charset=utf-8"}]});
      if(body.operation==="content")return new Response(bytes,{headers:{"content-length":String(bytes.byteLength),"x-content-sha256":hash,"x-executable":"false","content-type":"text/plain; charset=utf-8"}});
      return Response.json({status:"closed"});
    }});
    f.db.transfers.set("xfer-i",{id:"xfer-i",tenant_id:"tenant-a",owner_id:"user-a",computer_id:"computer-a",allocation_id:"allocation-a",allocation_generation:1,
      direction:"import",idempotency_key:"import-i",status:"indeterminate",request_json:JSON.stringify({paths:["input.txt"],publish:false}),
      receipt_json:JSON.stringify({direction:"import",sourceRevision:9,files:[{path:"input.txt",sha256:await sha("input v1"),size:8,contentType:"text/plain; charset=utf-8"}]})});
    const dispatch=noDispatch();

    const response=await reconcile(f,"xfer-i");

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"artifact_source_revision_changed"});
    expect(f.db.transfers.get("xfer-i")).toMatchObject({status:"conflicted",error_code:"artifact_source_revision_changed"});
    expect(f.workspaceOperations).toEqual(["open","snapshot","content","close"]);
    expect(dispatch).not.toHaveBeenCalled();
  });

  async function seedStaged(f:Awaited<ReturnType<typeof setup>>,patch:Record<string,unknown>={}){
    f.db.transfers.set("xfer-p",{id:"xfer-p",tenant_id:"tenant-a",owner_id:"user-a",computer_id:"computer-a",allocation_id:"allocation-a",allocation_generation:1,
      direction:"stage_output",status:"staged",workspace_session_id:sessionId,workspace_fence:2,base_revision:9,stage_id:"stage-p",
      receipt_json:JSON.stringify({direction:"stage_output",stageId:"stage-p"}),...patch});
  }
  const publish=(f:Awaited<ReturnType<typeof setup>>)=>f.send("/computers/computer-a/artifact-transfers/xfer-p/publish","POST");

  it("keeps a staged transfer retryable when the publication outcome is unknown and retries under the same key",async()=>{
    const requests:Record<string,unknown>[]=[];let attempt=0;
    const f=await setup({state:"running",workspace:true,workspaceHandler:async body=>{
      requests.push(body);
      if(body.operation==="publish"){attempt++;return attempt===1?Response.json({error:"timeout"},{status:504}):Response.json({publication:{id:"publication-p",status:"published"}});}
      return Response.json({status:"closed"});
    }});
    await seedStaged(f);
    const dispatch=noDispatch();

    const uncertain=await publish(f);
    expect(uncertain.status).toBe(202);
    expect(await uncertain.json()).toMatchObject({error_code:"artifact_publication_outcome_unknown"});
    expect(f.db.transfers.get("xfer-p")).toMatchObject({status:"staged"});

    const retried=await publish(f);
    expect(retried.status).toBe(200);
    expect(await retried.json()).toMatchObject({transfer:{id:"xfer-p",status:"published",receipt:{publicationId:"publication-p"}}});
    const publishes=requests.filter(request=>request.operation==="publish");
    expect(publishes).toHaveLength(2);
    expect(publishes.map(request=>request.idempotencyKey)).toEqual(["agent37-artifact:xfer-p","agent37-artifact:xfer-p"]);
    expect(f.db.transfers.get("xfer-p")).toMatchObject({status:"published"});
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("records a conflicted publication without closing the workspace session",async()=>{
    const requests:Record<string,unknown>[]=[];
    const f=await setup({state:"running",workspace:true,workspaceHandler:async body=>{
      requests.push(body);
      if(body.operation==="publish")return Response.json({publication:{id:"publication-c",status:"conflicted"}});
      return Response.json({status:"closed"});
    }});
    await seedStaged(f);
    noDispatch();
    const response=await publish(f);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({transfer:{status:"conflicted",receipt:{publicationId:"publication-c",status:"conflicted"}}});
    expect(f.db.transfers.get("xfer-p")).toMatchObject({status:"conflicted"});
    expect(requests.map(request=>request.operation)).toEqual(["publish"]);
  });

  it.each([
    {name:"an import transfer",patch:{direction:"import"}},
    {name:"an indeterminate transfer",patch:{status:"indeterminate"}},
    {name:"a transfer without a stage id",patch:{stage_id:null}},
    {name:"a transfer without a workspace session",patch:{workspace_session_id:null}},
    {name:"a transfer with a non-integer fence",patch:{workspace_fence:null}},
  ])("refuses to publish $name",async({patch})=>{
    const f=await setup({state:"running",workspace:true});
    await seedStaged(f,patch);
    noDispatch();
    const response=await publish(f);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error_code:"artifact_transfer_not_publishable"});
    expect(f.workspaceOperations).toEqual([]);
  });
});
