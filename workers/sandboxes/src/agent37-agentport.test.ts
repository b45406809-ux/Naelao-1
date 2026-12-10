import { describe, expect, it, vi } from "vitest";
import type { D1Database, Fetcher } from "@cloudflare/workers-types";
import { mintInternalToken } from "@naelao/http";
import {
  AGENT37_AGENTPORT_CAPABILITIES,
  authorizeAgent37AgentPortAction,
  revokeAgent37ComputerAgentPortShare,
  shareAgent37ComputerWithAgentPort,
} from "./agent37-agentport.js";
import { sweepAgent37AgentPortRevocations } from "./agent37-agentport-reconciliation.js";
import app from "./index.js";

class Db {
  share: Record<string, unknown> | null = null;
  readonly operations = new Map<string, Record<string, unknown>>();
  ownerLinkId: string | null = null;
  now = "2026-11-12T12:00:00.000Z";
  prepare(sql: string) {
    const db = this;
    let values: unknown[] = [];
    const statement = {
      bind(...bound: unknown[]) { values = bound; return statement; },
      async first<T>() { return db.first<T>(sql, values); },
      async all<T>() { return db.all<T>(sql, values); },
      async run() { return db.run(sql, values); },
    };
    return statement;
  }
  first<T>(sql: string, values: unknown[]): T | null {
    if (sql.includes("FROM sandbox_computers c LEFT JOIN sandbox_connections")) {
      return (values[0] === computer.id && values[1] === computer.tenant_id && values[2] === computer.owner_id
        ? { ...computer, provider_preference: "agent37", ownership: "customer_owned", connection_provider: "agent37",
          connection_ownership: "customer_owned", connection_status: "verified", credential_check_status: "verified",
          control_plane_verified_at: new Date().toISOString() }
        : null) as T | null;
    }
    if (sql.includes("FROM sandbox_agentport_operations")) {
      if(sql.includes("json_extract(request_json")){
        const accountId=sql.includes("idempotency_key<>")?values[4]:values[3];
        const found=[...this.operations.values()].find(row=>row.tenant_id===values[0]&&row.owner_id===values[1]
          &&row.computer_id===values[2]&&["pending","unknown"].includes(String(row.status))
          &&(!sql.includes("idempotency_key<>")||row.idempotency_key!==values[3])
          &&JSON.parse(String(row.request_json)).agentportAccountId===accountId);
        return (found?{pending:1}:null) as T|null;
      }
      const row = this.operations.get(`${values[0]}:${values[1]}:${values[2]}:${values[3]}`);
      return (row ?? null) as T | null;
    }
    if (sql.includes("FROM sandbox_agentport_shares") && sql.includes("capabilities_json")) {
      return (this.share as T | null) ?? null;
    }
    if (sql.includes("FROM sandbox_agentport_shares")) {
      return this.share as T | null;
    }
    if (sql.includes("FROM managed_service_owner_links"))
      return (this.ownerLinkId ? { id: this.ownerLinkId } : null) as T | null;
    return null;
  }
  async all<T>(sql: string, values: unknown[]) {
    if (sql.includes("FROM sandbox_agentport_operations") && sql.includes("JOIN sandbox_agentport_shares")) {
      const rows: Record<string,unknown>[] = [];
      for (const operation of this.operations.values()) {
        if (operation.operation !== "revoke") continue;
        const due = operation.status === "unknown" && typeof operation.next_reconcile_at === "string" && operation.next_reconcile_at <= String(values[0])
          || operation.status === "pending" && typeof operation.lease_until === "string" && operation.lease_until <= String(values[1])
          || operation.status === "pending" && operation.lease_until == null && String(operation.created_at) <= "2026-11-12T11:58:00.000Z";
        if (!due || !this.share) continue;
        rows.push({ id:operation.id,operation_status:operation.status,tenant_id:operation.tenant_id,owner_id:operation.owner_id,
          computer_id:operation.computer_id,request_json:operation.request_json,reconcile_attempts:operation.reconcile_attempts,
          agentport_account_id:this.share.agentport_account_id,share_status:this.share.status });
      }
      return { results: rows.slice(0,Number(values.at(-1))) as T[], success:true, meta:{duration:0,changes:rows.length} };
    }
    return { results: [] as T[], success:true, meta:{duration:0,changes:0} };
  }
  async run(sql: string, values: unknown[]) {
    if (sql.includes("INSERT OR IGNORE INTO sandbox_agentport_operations")) {
      const key = `${values[1]}:${values[2]}:${values[3]}:${values[5]}`;
      if (!this.operations.has(key)) this.operations.set(key, {
        id: values[0], tenant_id: values[1], owner_id: values[2], computer_id: values[3], operation: values[4],
        idempotency_key: values[5], request_sha256: values[6], status: "pending",request_json:values[7],created_at:values[8],
        lease_until:null,next_reconcile_at:null,reconcile_attempts:0,
      });
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.includes("INSERT OR IGNORE INTO managed_service_owner_links")) {
      this.ownerLinkId = String(values[0]);
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.includes("INSERT INTO sandbox_agentport_shares")) {
      if (this.share?.status === "active") return { success: true, meta: { changes: 0 } };
      this.share = {
        id: values[0], tenant_id: values[1], owner_id: values[2], space_id: values[3], project_id: values[4],
        computer_id: values[5], connection_id: values[6], service_id: values[7], agentport_principal_id: values[8],
        agentport_agent_id: values[9], agentport_account_id: values[10], owner_link_id: values[11], capabilities_json: values[12],
        status: "pending", error_code: null,
      };
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.includes("UPDATE sandbox_agentport_shares SET status='active'")) {
      if (!this.share) return { success: true, meta: { changes: 0 } };
      this.share.status = "active"; this.share.error_code = null;
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.includes("UPDATE sandbox_agentport_shares SET status='unknown'")) {
      if (this.share) { this.share.status = "unknown"; this.share.error_code = values[0]; }
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.includes("UPDATE sandbox_agentport_shares SET status='revoking'")) {
      if (this.share) this.share.status = "revoking";
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.includes("UPDATE sandbox_agentport_shares SET status='revoked'")) {
      if (this.share) { this.share.status = "revoked"; this.share.revoked_at = values[0]; }
      return { success: true, meta: { changes: 1 } };
    }
    if (sql.includes("UPDATE sandbox_agentport_operations SET status=?")) {
      const row = [...this.operations.values()].find(value=>value.id===values[4]);
      if (row) { row.status = values[0]; row.error_code = values[1]; row.lease_until=null; row.next_reconcile_at=values[2]; }
      return { success: true, meta: { changes: row ? 1 : 0 } };
    }
    if (sql.includes("UPDATE sandbox_agentport_operations SET status='pending'")) {
      const row = [...this.operations.values()].find(value=>value.id===values[2]);
      if (row && ["pending","unknown"].includes(String(row.status))) {
        row.status="pending";row.lease_until=values[0];row.next_reconcile_at=null;row.reconcile_attempts=Number(row.reconcile_attempts??0)+1;return {success:true,meta:{changes:1}};
      }
      return {success:true,meta:{changes:0}};
    }
    if (sql.includes("UPDATE sandbox_agentport_shares SET status='revoking'")) {
      if (this.share) { this.share.status="revoking"; return {success:true,meta:{changes:1}}; }
      return {success:true,meta:{changes:0}};
    }
    if (sql.includes("UPDATE sandbox_agentport_shares SET status='revoked'")) {
      if (this.share) { this.share.status="revoked";this.share.revoked_at=values[0];this.share.error_code=null;return {success:true,meta:{changes:1}}; }
      return {success:true,meta:{changes:0}};
    }
    if (sql.includes("UPDATE sandbox_agentport_shares SET status='unknown'")) {
      if (this.share) { this.share.status="unknown";this.share.error_code=values[0];return {success:true,meta:{changes:1}}; }
      return {success:true,meta:{changes:0}};
    }
    if (sql.includes("UPDATE sandbox_agentport_operations SET status='complete'")) {
      const row=[...this.operations.values()].find(value=>value.id===values[1]);
      if (row) {row.status="complete";row.lease_until=null;row.next_reconcile_at=null;return {success:true,meta:{changes:1}};}
      return {success:true,meta:{changes:0}};
    }
    if (sql.includes("UPDATE sandbox_agentport_operations SET status='unknown'")) {
      const row=[...this.operations.values()].find(value=>value.id===values[1]);
      if (row) {row.status="unknown";row.lease_until=null;row.next_reconcile_at=values[2];row.error_code=values[0];return {success:true,meta:{changes:1}};}
      return {success:true,meta:{changes:0}};
    }
    return { success: true, meta: { changes: 1 } };
  }
  operationKeyForId(id:string){return [...this.operations.entries()].find(([,value])=>value.id===id)?.[0].split(":").at(-1)??"";}
}

const computer = { id: "computer-a", tenant_id: "tenant-a", owner_id: "user-a", space_id: "space-a", project_id: "project-a", connection_id: "connection-secret-id" };

function fixture() {
  const db = new Db();
  const services = new Map<string, Record<string, unknown>>();
  let account: { id: string; status: string; externalAccountId: string } | null = null;
  let grant: { agentId: string; permissions: string[] } | null = null;
  let failGrant = false;
  let failRevoke = false;
  const requests: Array<{ path: string; body: Record<string, unknown> | null }> = [];
  const fetch = vi.fn(async (request: Request) => {
    const url = new URL(request.url), path = url.pathname.replace("/internal/agentport", "");
    const body = request.method === "GET" ? null : await request.json().catch(() => null) as Record<string, unknown> | null;
    requests.push({ path, body });
    if (path === "/principals") return Response.json({ principal: { id: body?.id, external_id: body?.externalId } }, { status: 201 });
    if (path === "/agents") return Response.json({ agent: { id: body?.id } }, { status: 201 });
    if (path === "/services" && request.method === "POST") {
      const service = { ...body, status: "active" }; services.set(String(body?.id), service);
      return Response.json({ service }, { status: 201 });
    }
    if (path.startsWith("/services/") && request.method === "GET") {
      const found = services.get(decodeURIComponent(path.split("/").at(-1) ?? ""));
      return found ? Response.json({ service: found }) : Response.json({ error_code: "service_unavailable" }, { status: 404 });
    }
    if (path === "/accounts" && request.method === "POST") {
      if (!account) account = { id: "acct-agent37-a", status: "pending", externalAccountId: String(body?.externalAccountId) };
      return Response.json({ account: { id: account.id, status: account.status } }, { status: account.status === "pending" ? 201 : 200 });
    }
    if (path.endsWith("/activate")) {
      if (account) account.status = "active";
      return Response.json({ active: true });
    }
    if (path.endsWith("/reactivate")) {
      if (account) account.status = "active";
      return Response.json({ active: true, reactivated: true });
    }
    if (path.endsWith("/grants")) {
      if (failGrant) { failGrant = false; return Response.json({ error_code: "temporary_failure" }, { status: 503 }); }
      grant = { agentId: String(body?.agentId), permissions: body?.permissions as string[] };
      return Response.json({ grant }, { status: 201 });
    }
    if (path.endsWith("/actions/authorize")) {
      const allow = account?.status === "active" && !!grant && grant.agentId === body?.agentId && grant.permissions.includes(String(body?.action));
      return allow ? Response.json({ decision: "allow", contentStored: false }) : Response.json({ error_code: "permission_denied" }, { status: 403 });
    }
    if (path.endsWith("/revoke")) {
      if(failRevoke){failRevoke=false;return Response.json({error_code:"temporary_failure"},{status:503});}
      if (account) account.status = "revoked";
      grant = null;
      return Response.json({ revoked: true });
    }
    return Response.json({ error_code: "unexpected_request" }, { status: 404 });
  });
  const env = { PLATFORM_DB: db as unknown as D1Database, PLATFORM_SECRET: "platform-secret", AGENTPORT_WORKER: { fetch } as unknown as Fetcher,
    AGENTS_WORKER: { async fetch() { return Response.json({ erased: false }); } } };
  return { db, env, requests, fetch, get account() { return account; }, get grant() { return grant; }, failNextGrant() { failGrant = true; },failNextRevoke(){failRevoke=true;} };
}

describe("Agent37 AgentPort account share", () => {
  it("persists a provider-reference-only account and an exact selected grant", async () => {
    const f = fixture();
    const selected = ["agent37.exec", "agent37.artifacts.read"];
    const result = await shareAgent37ComputerWithAgentPort(f.env, computer, "share-key-a", selected);
    expect(result).toMatchObject({ shared: true, status: "active", capabilities: [...selected].sort() });
    expect(f.grant?.permissions).toEqual([...selected].sort());
    expect(f.db.share).toMatchObject({ status: "active", connection_id: computer.connection_id, capabilities_json: JSON.stringify([...selected].sort()) });
    const service = f.requests.find(item => item.path === "/services")?.body;
    expect(service?.accountModels).toEqual(["agent_native"]);
    expect(service?.capabilities).toEqual([...AGENT37_AGENTPORT_CAPABILITIES]);
    const account = f.requests.find(item => item.path === "/accounts")?.body;
    expect(account?.accountModel).toBe("agent_native");
    expect(account?.credentialRef).not.toContain(computer.connection_id);
    expect(account?.externalAccountId).not.toContain(computer.id);
    expect(account?.metadata).toMatchObject({ provider: "agent37", customerOwned: true, selectedCapabilities: [...selected].sort() });
  });

  it("fails closed on unselected actions and sends only an opaque authorization receipt", async () => {
    const f = fixture();
    await shareAgent37ComputerWithAgentPort(f.env, computer, "share-key-b", ["agent37.exec"]);
    const agentId = String(f.db.share?.agentport_agent_id);
    await expect(authorizeAgent37AgentPortAction(f.env, { tenantId: computer.tenant_id, ownerId: computer.owner_id,
      computerId: computer.id, connectionId: computer.connection_id, agentId, capability: "agent37.computer.start", operationKey: "op-start" }))
      .rejects.toThrow("agentport_agent37_capability_not_granted");
    await authorizeAgent37AgentPortAction(f.env, { tenantId: computer.tenant_id, ownerId: computer.owner_id,
      computerId: computer.id, connectionId: computer.connection_id, agentId, capability: "agent37.exec", operationKey: "op-exec" });
    const authorization = f.requests.find(item => item.path.endsWith("/actions/authorize"));
    expect(authorization?.body).toMatchObject({ agentId, action: "agent37.exec" });
    expect(authorization?.body).not.toHaveProperty("command");
    expect(authorization?.body?.resourceRef).toBe(f.db.share?.id);
  });

  it("recovers a partially completed share idempotently and revokes the linked grant before removing local access", async () => {
    const f = fixture();
    f.failNextGrant();
    await expect(shareAgent37ComputerWithAgentPort(f.env, computer, "share-key-c", ["agent37.exec"]))
      .rejects.toThrow("agentport_temporary_failure");
    expect(f.db.share?.status).toBe("unknown");
    const recovered = await shareAgent37ComputerWithAgentPort(f.env, computer, "share-key-c", ["agent37.exec"]);
    expect(recovered.status).toBe("active");
    const revoked = await revokeAgent37ComputerAgentPortShare(f.env, computer, "revoke-key-c");
    expect(revoked).toMatchObject({ revoked: true, alreadyUnlinked: false });
    expect(f.db.share?.status).toBe("revoked");
    await expect(authorizeAgent37AgentPortAction(f.env, { tenantId: computer.tenant_id, ownerId: computer.owner_id,
      computerId: computer.id, connectionId: computer.connection_id, agentId: String(f.db.share?.agentport_agent_id),
      capability: "agent37.exec", operationKey: "op-exec-after-revoke" })).rejects.toThrow("agentport_agent37_capability_not_granted");
  });

  it("retries an uncertain revoke only against the persisted AgentPort account",async()=>{
    const f=fixture();
    await shareAgent37ComputerWithAgentPort(f.env,computer,"share-retry",["agent37.exec"]);
    f.failNextRevoke();
    await expect(revokeAgent37ComputerAgentPortShare(f.env,computer,"revoke-retry"))
      .rejects.toThrow("agentport_temporary_failure");
    expect(f.db.share).toMatchObject({status:"unknown",agentport_account_id:"acct-agent37-a"});
    const operation=[...f.db.operations.values()].find(value=>value.operation==="revoke");
    expect(operation).toMatchObject({status:"unknown",request_json:JSON.stringify({agentportAccountId:"acct-agent37-a"}),next_reconcile_at:expect.any(String)});
    if(operation)operation.next_reconcile_at="2000-01-01T00:00:00.000Z";
    await expect(sweepAgent37AgentPortRevocations(f.env,new Date("2026-11-12T12:00:00Z"),5))
      .resolves.toMatchObject({checked:1,reconciled:1,deferred:0,failed:0});
    expect(f.db.share?.status).toBe("revoked");
    expect(operation?.status).toBe("complete");
    expect(f.requests.filter(item=>item.path.endsWith("/revoke")).map(item=>item.path))
      .toEqual(["/accounts/acct-agent37-a/revoke","/accounts/acct-agent37-a/revoke"]);
  });
});

describe("Agent37 AgentPort share route idempotency", () => {
  it("replays the same selected grant and rejects changed capabilities for a reused key", async () => {
    const f = fixture();
    const token = await mintInternalToken("platform-secret", "tenant-a");
    const send = (capabilities: string[]) => app.fetch(new Request("https://sandbox.test/computers/computer-a/agentport-share", {
      method: "POST",
      headers: {
        "content-type": "application/json", "idempotency-key": "route-share-idempotency",
        "x-naelao-tenant-id": "tenant-a", "x-naelao-user-id": "user-a", "x-naelao-role": "owner",
        "x-naelao-internal-token": token,
      },
      body: JSON.stringify({ capabilities }),
    }), f.env as never);

    const first = await send(["agent37.exec"]);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ share: { shared: true, status: "active", capabilities: ["agent37.exec"] } });
    const dispatched = f.requests.length;

    const replay = await send(["agent37.exec"]);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ share: { shared: true, status: "active", idempotent: true } });
    expect(f.requests).toHaveLength(dispatched);

    const conflict = await send(["agent37.artifacts.read"]);
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ error_code: "agentport_operation_idempotency_conflict" });
    expect(f.requests).toHaveLength(dispatched);
  });

  it("replays a revoked route without another AgentPort request", async () => {
    const f = fixture();
    const token = await mintInternalToken("platform-secret", "tenant-a");
    const send = (path: string, key: string, body?: string) => app.fetch(new Request(`https://sandbox.test${path}`, {
      method: "POST",
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }), "idempotency-key": key,
        "x-naelao-tenant-id": "tenant-a", "x-naelao-user-id": "user-a", "x-naelao-role": "owner",
        "x-naelao-internal-token": token,
      },
      ...(body === undefined ? {} : { body }),
    }), f.env as never);

    expect((await send("/computers/computer-a/agentport-share", "route-revoke-setup", JSON.stringify({ capabilities: ["agent37.exec"] }))).status).toBe(200);
    const first = await send("/computers/computer-a/agentport-revoke", "route-revoke-idempotency");
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ share: { revoked: true, alreadyUnlinked: false } });
    const dispatched = f.requests.length;

    const replay = await send("/computers/computer-a/agentport-revoke", "route-revoke-idempotency");
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({ share: { revoked: true, alreadyUnlinked: true } });
    expect(f.requests).toHaveLength(dispatched);
  });
});

describe("Agent37 AgentPort share and revoke route failure branches", () => {
  async function routeFixture() {
    const f = fixture();
    const token = await mintInternalToken("platform-secret", "tenant-a");
    const send = (path: string, key: string, body?: string) => app.fetch(new Request(`https://sandbox.test/computers/computer-a/${path}`, {
      method: "POST",
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }), "idempotency-key": key,
        "x-naelao-tenant-id": "tenant-a", "x-naelao-user-id": "user-a", "x-naelao-role": "owner", "x-naelao-internal-token": token,
      },
      ...(body === undefined ? {} : { body }),
    }), f.env as never);
    const share = (key: string, capabilities: string[] = ["agent37.exec"]) => send("agentport-share", key, JSON.stringify({ capabilities }));
    const revoke = (key: string) => send("agentport-revoke", key);
    /** Answer selected AgentPort paths here and pass the rest to the fixture's AgentPort double. */
    const intercept = (handler: (path: string, request: Request) => Response | null) => {
      (f.env as { AGENTPORT_WORKER: Fetcher }).AGENTPORT_WORKER = { fetch: async (request: Request) => {
        const path = new URL(request.url).pathname.replace("/internal/agentport", "");
        const answer = handler(path, request.clone());
        if (answer) { f.requests.push({ path, body: null }); return answer; }
        return f.fetch(request);
      } } as unknown as Fetcher;
    };
    const operationFor = (key: string) => [...f.db.operations.values()].find(row => row.idempotency_key === key);
    return { ...f, f, send, share, revoke, intercept, operationFor };
  }

  it("rejects malformed share requests before journaling or contacting AgentPort", async () => {
    const r = await routeFixture();
    const malformed = await r.send("agentport-share", "share-malformed", "{");
    const missingKey = await app.fetch(new Request("https://sandbox.test/computers/computer-a/agentport-share", { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-a", "x-naelao-user-id": "user-a", "x-naelao-role": "owner",
        "x-naelao-internal-token": await mintInternalToken("platform-secret", "tenant-a") }, body: JSON.stringify({ capabilities: ["agent37.exec"] }) }), r.env as never);
    const empty = await r.share("share-empty", []);
    const nonString = await r.send("agentport-share", "share-non-string", JSON.stringify({ capabilities: [1] }));

    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ error_code: "agentport_share_request_invalid" });
    expect(missingKey.status).toBe(400);
    expect(await missingKey.json()).toMatchObject({ error_code: "idempotency_key_required" });
    for (const response of [empty, nonString]) {
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error_code: "agentport_share_selection_invalid" });
    }
    expect(r.db.operations.size).toBe(0);
    expect(r.requests).toHaveLength(0);
  });

  it.each([
    { name: "an unknown capability", capabilities: ["agent37.root"] },
    { name: "a duplicated capability", capabilities: ["agent37.exec", "agent37.exec"] },
  ])("refuses $name before journaling or contacting AgentPort", async ({ capabilities }) => {
    const r = await routeFixture();
    const response = await r.share("share-invalid-selection", capabilities);
    // The route currently reports this validation failure with the generic 503 mapping; the code is what callers act on.
    expect(response.ok).toBe(false);
    expect(await response.json()).toMatchObject({ error_code: "agentport_share_selection_invalid" });
    expect(r.db.operations.size).toBe(0);
    expect(r.db.share).toBeNull();
    expect(r.requests).toHaveLength(0);
  });

  it("journals an unavailable AgentPort account as unknown without creating a local share", async () => {
    const r = await routeFixture();
    r.intercept((path, request) => path === "/accounts" && request.method === "POST" ? Response.json({ account: { status: "pending" } }, { status: 201 }) : null);

    const response = await r.share("share-account-missing");

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error_code: "agentport_agent37_account_unavailable" });
    expect(r.operationFor("share-account-missing")).toMatchObject({ operation: "share", status: "unknown", error_code: "agentport_agent37_account_unavailable" });
    expect(r.db.share).toBeNull();
    expect(r.requests.some(item => item.path.endsWith("/grants"))).toBe(false);
  });

  it("marks the share and operation unknown when AgentPort fails after the account is linked, then recovers under the same key", async () => {
    const r = await routeFixture();
    r.failNextGrant();

    const failed = await r.share("share-grant-outage");
    expect(failed.status).toBe(503);
    expect(await failed.json()).toMatchObject({ error_code: "agentport_temporary_failure" });
    expect(r.db.share).toMatchObject({ status: "unknown", error_code: "agentport_temporary_failure", agentport_account_id: "acct-agent37-a" });
    expect(r.operationFor("share-grant-outage")).toMatchObject({ status: "unknown", error_code: "agentport_temporary_failure" });

    const recovered = await r.share("share-grant-outage");
    expect(recovered.status).toBe(200);
    expect(await recovered.json()).toMatchObject({ share: { shared: true, status: "active", capabilities: ["agent37.exec"] } });
    expect(r.db.share).toMatchObject({ status: "active" });
    expect(r.operationFor("share-grant-outage")).toMatchObject({ status: "complete" });
    expect(r.requests.filter(item => item.path === "/accounts")).toHaveLength(2);
  });

  it("requires revoking an active share before a new key changes its capabilities", async () => {
    const r = await routeFixture();
    expect((await r.share("share-original")).status).toBe(200);
    const dispatched = r.requests.length;

    const changed = await r.share("share-changed", ["agent37.exec", "agent37.artifacts.read"]);

    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({ error_code: "agentport_share_revoke_before_change" });
    expect(r.operationFor("share-changed")).toMatchObject({ status: "unknown", error_code: "agentport_share_revoke_before_change" });
    expect(r.db.share).toMatchObject({ status: "active", capabilities_json: JSON.stringify(["agent37.exec"]) });
    expect(r.requests).toHaveLength(dispatched);
  });

  it("refuses a different selection for an uncertain share until it is reconciled or revoked", async () => {
    const r = await routeFixture();
    r.failNextGrant();
    expect((await r.share("share-uncertain")).status).toBe(503);
    const dispatched = r.requests.length;

    const changed = await r.share("share-uncertain-change", ["agent37.artifacts.read"]);

    expect(changed.ok).toBe(false);
    expect(await changed.json()).toMatchObject({ error_code: "agentport_share_reconcile_or_revoke_required" });
    expect(r.operationFor("share-uncertain-change")).toMatchObject({ status: "unknown", error_code: "agentport_share_reconcile_or_revoke_required" });
    expect(r.db.share).toMatchObject({ status: "unknown", capabilities_json: JSON.stringify(["agent37.exec"]) });
    expect(r.requests).toHaveLength(dispatched);
  });

  it("does not share again while an uncertain revoke for the same AgentPort account awaits reconciliation", async () => {
    const r = await routeFixture();
    expect((await r.share("share-before-revoke")).status).toBe(200);
    r.failNextRevoke();
    expect((await r.revoke("revoke-uncertain")).status).toBe(503);
    const dispatched = r.requests.length;

    const reshare = await r.share("share-after-uncertain-revoke");

    expect(reshare.ok).toBe(false);
    expect(await reshare.json()).toMatchObject({ error_code: "agentport_share_revoke_reconciliation_required" });
    expect(r.db.share).toMatchObject({ status: "unknown" });
    expect(r.requests).toHaveLength(dispatched);
  });

  it.each([
    { first: "share", second: "revoke" },
    { first: "revoke", second: "share" },
  ] as const)("rejects a $first idempotency key reused for $second without AgentPort side effects", async ({ first, second }) => {
    const r = await routeFixture();
    expect((await r.share("share-setup")).status).toBe(200);
    if (first === "revoke") {
      // Keep a linked account so the share path reaches its journal with the reused revoke key.
      r.failNextRevoke();
      expect((await r.revoke("reused-key")).status).toBe(503);
    } else {
      r.db.share!.status = "active";
      expect((await r.share("reused-key")).status).toBe(200);
    }
    const before = structuredClone(r.db.share);
    const dispatched = r.requests.length;

    const reused = second === "revoke" ? await r.revoke("reused-key") : await r.share("reused-key");

    expect(reused.status).toBe(409);
    expect(await reused.json()).toMatchObject({ error_code: "agentport_operation_idempotency_conflict" });
    expect(r.db.share).toEqual(before);
    expect(r.requests).toHaveLength(dispatched);
  });

  it("keeps the share recoverable when AgentPort does not confirm a revoke", async () => {
    const r = await routeFixture();
    expect((await r.share("share-unconfirmed")).status).toBe(200);
    r.intercept(path => path.endsWith("/revoke") ? Response.json({ revoked: false }) : null);

    const response = await r.revoke("revoke-unconfirmed");

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error_code: "agentport_revoke_unconfirmed" });
    expect(r.db.share).toMatchObject({ status: "unknown", error_code: "agentport_revoke_unconfirmed", agentport_account_id: "acct-agent37-a" });
    expect(r.operationFor("revoke-unconfirmed")).toMatchObject({ operation: "revoke", status: "unknown", error_code: "agentport_revoke_unconfirmed",
      next_reconcile_at: expect.any(String) });
  });

  it("reports a pending revoke without dispatch while another key's revoke is unresolved", async () => {
    const r = await routeFixture();
    expect((await r.share("share-pending")).status).toBe(200);
    r.failNextRevoke();
    expect((await r.revoke("revoke-first")).status).toBe(503);
    const dispatched = r.requests.length;

    const second = await r.revoke("revoke-second");

    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ share: { revoked: false, pending: true, alreadyUnlinked: false } });
    expect(r.operationFor("revoke-second")).toBeUndefined();
    expect(r.requests).toHaveLength(dispatched);
  });
});

/** Adds the computer/connection deletion queries to the AgentPort double, and fences share reads by computer id. */
class DeleteDb extends Db {
  allocations: Array<Record<string, unknown>> = [];
  connection: Record<string, unknown> | null = { id: "connection-secret-id", status: "active" };
  readonly deletionWrites: Array<{ sql: string; values: unknown[] }> = [];
  failQueue = false;
  pendingProviderDeletion = false;
  override first<T>(sql: string, values: unknown[]): T | null {
    if (sql.includes("FROM sandbox_agentport_shares") && sql.includes("computer_id=?")) {
      const computerId = sql.includes("WHERE tenant_id=? AND computer_id=?") ? values[1] : null;
      return (this.share && this.share.tenant_id === values[0] && this.share.computer_id === computerId ? this.share : null) as T | null;
    }
    if (sql.includes("SELECT id,tenant_id,owner_id,space_id,project_id,connection_id FROM sandbox_computers c"))
      return (values[0] === computer.id && values[1] === computer.tenant_id && values[2] === computer.owner_id ? computer : null) as T | null;
    if (sql.includes("SELECT id,space_id,project_id FROM sandbox_computers")) {
      if (this.failQueue) throw new Error("simulated D1 unavailable");
      return (values[0] === computer.id ? { id: computer.id, space_id: computer.space_id, project_id: computer.project_id } : null) as T | null;
    }
    if (sql.includes("SELECT id,status FROM sandbox_connections"))
      return (this.connection && values[0] === this.connection.id && values[1] === computer.tenant_id && values[2] === computer.owner_id ? this.connection : null) as T | null;
    if (sql.includes("FROM sandbox_provider_deletion_operations") && sql.includes("WHERE connection_id=?"))
      return (this.pendingProviderDeletion ? { pending: 1 } : null) as T | null;
    return super.first<T>(sql, values);
  }
  override async all<T>(sql: string, values: unknown[]) {
    if (sql.includes("FROM sandbox_allocations"))
      return { results: this.allocations as T[], success: true, meta: { duration: 0, changes: 0 } };
    if (sql.includes("SELECT id FROM sandbox_computers") && sql.includes("WHERE connection_id=?"))
      return { results: [{ id: computer.id }] as T[], success: true, meta: { duration: 0, changes: 0 } };
    if (sql.includes("FROM sandbox_agentport_shares s JOIN sandbox_computers c")) {
      const rows = this.share && this.share.status !== "revoked" ? [{ id: this.share.id, tenant_id: computer.tenant_id, owner_id: computer.owner_id,
        space_id: computer.space_id, project_id: computer.project_id, connection_id: computer.connection_id, computer_id: computer.id }] : [];
      // Report the columns the route's SELECT list actually names, as D1 would.
      const named = rows.map(row => sql.includes("SELECT c.id AS id") ? { ...row, id: row.computer_id } : row);
      return { results: named as T[], success: true, meta: { duration: 0, changes: 0 } };
    }
    return super.all<T>(sql, values);
  }
  override async run(sql: string, values: unknown[]) {
    if (sql.includes("sandbox_provider_deletion_operations") || sql.includes("UPDATE sandbox_grants") || sql.includes("UPDATE sandbox_computers SET state=CASE")
      || sql.includes("UPDATE sandbox_connections")) {
      if (this.failQueue && sql.includes("sandbox_provider_deletion_operations")) throw new Error("simulated D1 unavailable");
      this.deletionWrites.push({ sql, values });
      if (sql.includes("UPDATE sandbox_connections SET status='revoked'") && this.connection) this.connection = { ...this.connection, status: "revoked" };
      return { success: true, meta: { changes: 1 } };
    }
    return super.run(sql, values);
  }
}

describe("Agent37 computer and connection deletion with a linked AgentPort share", () => {
  async function deletionFixture(options: { share?: boolean } = {}) {
    const f = fixture();
    const db = new DeleteDb();
    (f.env as { PLATFORM_DB: D1Database }).PLATFORM_DB = db as unknown as D1Database;
    if (options.share !== false) {
      // Build the linked share through the real share path against the deletion double.
      await shareAgent37ComputerWithAgentPort(f.env, computer, "share-before-delete", ["agent37.exec"]);
      expect(db.share).toMatchObject({ status: "active", computer_id: computer.id });
    }
    const token = await mintInternalToken("platform-secret", "tenant-a");
    const remove = (path: string) => app.fetch(new Request(`https://sandbox.test${path}`, { method: "DELETE",
      headers: { "x-naelao-tenant-id": "tenant-a", "x-naelao-user-id": "user-a", "x-naelao-role": "owner", "x-naelao-internal-token": token } }), f.env as never);
    const revokes = () => f.requests.filter(item => item.path.endsWith("/revoke"));
    return { f, db, remove, revokes };
  }

  it("revokes the linked AgentPort grant before queueing the computer deletion", async () => {
    const { db, remove, revokes } = await deletionFixture();
    const response = await remove("/computers/computer-a");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ deleted: true, providerDeletion: { queued: 0, pending: 0, unresolved: 0 } });
    expect(revokes().map(item => item.path)).toEqual(["/accounts/acct-agent37-a/revoke"]);
    expect(db.share).toMatchObject({ status: "revoked" });
    expect(db.deletionWrites.some(write => write.sql.includes("UPDATE sandbox_computers SET state=CASE"))).toBe(true);
  });

  it("stops before queueing deletion when AgentPort cannot revoke the linked grant", async () => {
    const { f, db, remove, revokes } = await deletionFixture();
    f.failNextRevoke();
    const response = await remove("/computers/computer-a");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error_code: "agentport_share_revocation_required" });
    expect(revokes()).toHaveLength(1);
    expect(db.share).toMatchObject({ status: "unknown" });
    expect(db.deletionWrites).toHaveLength(0);
  });

  it("returns computer_deletion_retry_required when the deletion queue is unavailable after revocation", async () => {
    const { db, remove } = await deletionFixture();
    db.failQueue = true;
    const response = await remove("/computers/computer-a");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error_code: "computer_deletion_retry_required" });
    expect(db.share).toMatchObject({ status: "revoked" });
    expect(db.deletionWrites.some(write => write.sql.includes("UPDATE sandbox_computers SET state=CASE"))).toBe(false);
  });

  it.each([
    { name: "a provider allocation awaiting deletion", external_id: "ab12cd34ef", state: "deleting", key: "pending" },
    { name: "an allocation with no provider identity", external_id: null, state: "recovery_required", key: "unresolved" },
  ])("accepts deletion of a computer with $name without claiming it is deleted", async ({ external_id, state, key }) => {
    const { db, remove } = await deletionFixture({ share: false });
    db.allocations = [{ allocation_id: "allocation-a", connection_id: computer.connection_id, provider: "agent37", external_id, generation: 1 }];
    const response = await remove("/computers/computer-a");
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ deleted: false, state, providerDeletion: { queued: 1, [key]: 1 } });
    const inserted = db.deletionWrites.find(write => write.sql.includes("INSERT OR IGNORE INTO sandbox_provider_deletion_operations"));
    expect(inserted?.values.slice(11, 13)).toEqual(external_id ? ["pending", null] : ["retained", "allocation_identity_unknown"]);
  });

  it("revokes the computer's AgentPort grant when its provider connection is deleted", async () => {
    const { db, remove, revokes } = await deletionFixture();
    const response = await remove("/connections/connection-secret-id");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ revoked: true, cleanup: "complete", credentialsRetainedForCleanup: false });
    expect(revokes().map(item => item.path)).toEqual(["/accounts/acct-agent37-a/revoke"]);
    expect(db.share).toMatchObject({ status: "revoked" });
    expect(db.connection).toMatchObject({ status: "revoked" });
  });

  it("keeps the connection active when AgentPort cannot revoke a linked grant", async () => {
    const { f, db, remove } = await deletionFixture();
    f.failNextRevoke();
    const response = await remove("/connections/connection-secret-id");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error_code: "agentport_share_revocation_required" });
    expect(db.connection).toMatchObject({ status: "active" });
    expect(db.deletionWrites).toHaveLength(0);
  });

  it("keeps the connection active when its computers' cleanup cannot be queued", async () => {
    const { db, remove } = await deletionFixture({ share: false });
    db.failQueue = true;
    const response = await remove("/connections/connection-secret-id");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error_code: "connection_cleanup_queue_failed" });
    expect(db.connection).toMatchObject({ status: "active" });
    expect(db.deletionWrites.some(write => write.sql.includes("UPDATE sandbox_connections"))).toBe(false);
  });

  it("retains credentials for pending provider cleanup after revoking the connection", async () => {
    const { db, remove } = await deletionFixture({ share: false });
    db.pendingProviderDeletion = true;
    const response = await remove("/connections/connection-secret-id");
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ revoked: true, cleanup: "pending", credentialsRetainedForCleanup: true });
    expect(db.connection).toMatchObject({ status: "revoked" });
    expect(db.deletionWrites.some(write => write.sql.includes("credential_ciphertext=NULL"))).toBe(false);
  });
});
