import { afterEach, describe, expect, it, vi } from "vitest";
import { mintInternalToken } from "@naelao/http";
import worker from "../../workers/agents/src/index.js";
import { createFakeD1 } from "../stubs/d1-sqlite.js";

describe("human approval authority with actual SQLite membership",()=>{
  afterEach(()=>vi.unstubAllGlobals());
  it("denies agents, viewers, editors and revoked owners before touching HITL state",async()=>{
    const db=createFakeD1(["CREATE TABLE orgs(id TEXT,status TEXT);INSERT INTO orgs VALUES ('tenant','active');CREATE TABLE spaces(id TEXT,tenant_id TEXT,status TEXT);INSERT INTO spaces VALUES ('space','tenant','active');CREATE TABLE org_members(org_id TEXT,user_id TEXT,role TEXT);INSERT INTO org_members VALUES ('tenant','user','owner');"]);
    // Only approve writes count as touching HITL state; reads of the row are not decisions.
    const approveCalls=vi.fn();
    // The approval was opened under session "session"; the binding check compares against it.
    const hitlFetch=async(input:string,init?:RequestInit)=>{
      if((init?.method??"GET")==="PUT") approveCalls(input);
      return Response.json({status:"approved",session_id:"session"});
    };
    const env={PLATFORM_SECRET:"secret",PLATFORM_DB:db as unknown as D1Database,HITL_APPROVAL_DO:{idFromName:(name:string)=>name,get:()=>({fetch:hitlFetch})}};
    const internal=await mintInternalToken("secret","tenant");
    const request=(role:string,sessionId="session")=>worker.fetch!(new Request(`https://agents/spaces/space/sessions/${sessionId}/approvals/approval/approve`,{method:"PUT",headers:{"x-naelao-tenant-id":"tenant","x-naelao-user-id":"user","x-naelao-role":role,"x-naelao-internal-token":internal}}),env as never,{waitUntil(){},passThroughOnException(){}} as never);
    for(const role of ["agent","viewer","editor"]) expect((await request(role)).status).toBe(403);
    expect(approveCalls).not.toHaveBeenCalled();
    expect((await request("owner")).status).toBe(200);
    // Spec item 7: an approval acted on through a different session is refused and never written.
    approveCalls.mockClear();
    expect((await request("owner","other-session")).status).toBe(404);
    expect(approveCalls).not.toHaveBeenCalled();
    db.db.exec("UPDATE orgs SET status='suspended'");approveCalls.mockClear();
    expect((await request("owner")).status).toBe(403);expect(approveCalls).not.toHaveBeenCalled();
    db.db.exec("UPDATE orgs SET status='active'");
    db.db.exec("DELETE FROM org_members");approveCalls.mockClear();
    expect((await request("owner")).status).toBe(403);expect(approveCalls).not.toHaveBeenCalled();
    db.db.close();
  });
});
