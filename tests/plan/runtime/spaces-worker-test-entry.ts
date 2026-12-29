import { getDOName } from "@naelao/crypto";
import { mintInternalToken } from "@naelao/http";
import { decryptProductAuthEmailPayload } from "../../../workers/spaces/src/product-auth-email-outbox.js";
import spacesWorker, { LockDO, ProductUserDO, SpaceTypeRegistryDO, SpaceDO as BaseSpaceDO } from "../../../workers/spaces/src/index.js";
import routerWorker, { RateLimitDO } from "../../../workers/router/src/index.js";
import authWorker from "../../../workers/auth/src/index.js";
import agentsWorker, { ConcurrencyDO, HITLApprovalDO, NaelaoAgentDO, WorkspaceCoordinatorDO } from "../../../workers/agents/src/index.js";

const builderResetMessages = new Map<string, { body: string; subject: string; receiptId: string }>();
const spaceInvitationMessages = new Map<string, { body: string; subject: string; receiptId: string }>();
const fakeProvisioningAttempts = new Map<string, number>();
const fakeProvisioningMessages = new Map<string, Array<Record<string, unknown>>>();
let fakeProvisioningEnabled = false;

/** Test-only bulk fixture seeding keeps the scale experiment on the real local SpaceDO. */
class RuntimeTestSpaceDO extends BaseSpaceDO {
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/__test/seed-blackboard-projects" && request.method === "POST") {
      const body = await request.json<{ spaceId?: string; count?: number }>().catch(() => ({}));
      const spaceId = body.spaceId ?? "";
      const count = body.count ?? 0;
      if (!/^[A-Za-z0-9._:-]{1,160}$/.test(spaceId) || !Number.isInteger(count) || count < 1 || count > 10_000)
        return Response.json({ error_code: "invalid_scale_seed" }, { status: 400 });

      // Force the normal initialization/migration path before inserting controlled test rows.
      const initialized = await super.fetch(new Request(`http://space-do/projects?space_id=${encodeURIComponent(spaceId)}`));
      if (!initialized.ok) return Response.json({ error_code: "space_do_initialization_failed", status: initialized.status }, { status: 500 });

      const sql = (this as unknown as { ctx: DurableObjectState }).ctx.storage.sql;
      const projectIds: string[] = [];
      const columns = "id,space_id,subspace_id,name,description,status,kind,is_singleton_kind,default_agent_id,max_threads,allowed_agent_ids,visibility,created_by,created_at,lifecycle,execution_ceiling,template_mode,viewport_config";
      const row = "(?,?,NULL,?,'','active','DualPane',0,NULL,0,NULL,'public',NULL,?,'finite',5,'cowork_studio','{}')";
      // Workerd's embedded SQLite has a smaller bind-variable ceiling than local desktop builds.
      for (let offset = 0; offset < count; offset += 20) {
        const batchCount = Math.min(20, count - offset);
        const values: Array<string | number> = [];
        const placeholders: string[] = [];
        for (let index = offset; index < offset + batchCount; index++) {
          const projectId = `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
          projectIds.push(projectId);
          placeholders.push(row);
          values.push(projectId, spaceId, `blackboard-scale-${String(index).padStart(5, "0")}`, "2026-11-02T00:00:00.000Z");
        }
        sql.exec(`INSERT OR REPLACE INTO projects(${columns}) VALUES ${placeholders.join(",")}`, ...values);
      }
      return Response.json({ seeded_projects: projectIds.length, first_project_id: projectIds[0], last_project_id: projectIds.at(-1) });
    }
    return super.fetch(request);
  }
}

export { RuntimeTestSpaceDO as SpaceDO, LockDO, ProductUserDO, RateLimitDO, SpaceTypeRegistryDO, ConcurrencyDO, HITLApprovalDO, NaelaoAgentDO, WorkspaceCoordinatorDO };

export default {
  async fetch(request: Request, env: Record<string, unknown>, ctx: ExecutionContext) {
    const url = new URL(request.url);
    const testEnv = {
      ...env,
      PRODUCT_SHELL_URL: env.PRODUCT_SHELL_URL ?? "http://127.0.0.1:3100",
      ...(fakeProvisioningEnabled ? {
        // Local-only queue consumer for J2.2. It is enabled by a loopback QA control route and
        // accepts only the explicitly named disposable QA journey spaces below.
        PROVISION_QUEUE: {
          send: async (message: Record<string, unknown>) => {
            const spaceId = String(message.spaceId ?? "");
            const tenantId = String(message.tenantId ?? "");
            const db = env.PLATFORM_DB as D1Database;
            const space = await db.prepare("SELECT name,status FROM spaces WHERE id=? AND tenant_id=?")
              .bind(spaceId, tenantId).first<{ name: string; status: string }>();
            if (!space || !tenantId.startsWith("qa-") || !space.name.startsWith("QA J2.2 ") || space.status !== "provisioning") {
              throw new Error("fake_provisioner_scope_rejected");
            }
            const messages = fakeProvisioningMessages.get(spaceId) ?? [];
            messages.push(structuredClone(message));
            fakeProvisioningMessages.set(spaceId, messages);
            const attempt = (fakeProvisioningAttempts.get(spaceId) ?? 0) + 1;
            fakeProvisioningAttempts.set(spaceId, attempt);
            await db.prepare("UPDATE spaces SET status=?,updated_at=datetime('now') WHERE id=? AND tenant_id=? AND status='provisioning'")
              .bind(attempt === 1 ? "error" : "active", spaceId, tenantId).run();
          },
        },
      } : {}),
      // Run cleanup through the real Agents Worker and its real WorkspaceCoordinatorDO in this
      // isolated Wrangler runtime. This test-only service adapter shares the local D1/R2/DO
      // bindings; it does not contact staging providers or create external resources.
      AGENTS_WORKER: {
        fetch: (agentRequest: Request) => agentsWorker.fetch(agentRequest, {
          ...env,
          // The real Agents Worker uses this internal service for project scope checks. Route it
          // back to the real local Spaces Worker; all dependencies remain inside this fixture.
          SPACES_WORKER: {
            fetch: (spaceRequest: Request) => spacesWorker.fetch(spaceRequest, testEnv as never, ctx),
          },
        } as never, ctx),
      },
      // All browser-plan email uses this local fake provider; no test sends email externally.
      NOTIFICATIONS_WORKER: {
        fetch: async (notification: Request) => {
          const payload = await notification.json() as { subject?: string; body?: string; notification_id?: string };
          const invitation = payload.notification_id?.startsWith("space-member-invite:") ?? false;
          const receiptId = `${invitation ? "qa-invite-mail" : "qa-mail"}-${crypto.randomUUID()}`;
          if (invitation) {
            const link = payload.body?.match(/https?:\/\/[^\s]+\/accept-invitation#[^\s]+/)?.[0];
            if (link) {
              const invitationId = new URLSearchParams(new URL(link).hash.slice(1)).get("invitation_id");
              if (invitationId) spaceInvitationMessages.set(invitationId, { body: payload.body ?? "", subject: payload.subject ?? "", receiptId });
            }
          }
          return Response.json({ delivered: true, provider_receipt_id: receiptId });
        },
      },
    };
    if (url.pathname === "/__test/browser/qa-provisioning-mode" && request.method === "POST") {
      const body = await request.json<{ enabled?: boolean }>().catch(() => ({}));
      if (typeof body.enabled !== "boolean") return Response.json({ error_code: "invalid_qa_provisioning_mode" }, { status: 400 });
      fakeProvisioningEnabled = body.enabled;
      return Response.json({ enabled: fakeProvisioningEnabled });
    }
    if (url.pathname === "/__test/browser/qa-remove-provisioning-intent" && request.method === "POST") {
      const body = await request.json<{ spaceId?: string }>().catch(() => ({}));
      const spaceId = body.spaceId ?? "";
      if (!/^[0-9a-f-]{36}$/i.test(spaceId)) return Response.json({ error_code: "invalid_qa_space" }, { status: 400 });
      const result = await (env.PLATFORM_DB as D1Database).prepare(
        "DELETE FROM space_provisioning_outbox WHERE space_id=? AND tenant_id LIKE 'qa-%' AND space_id IN (SELECT id FROM spaces WHERE name LIKE 'QA J2.2 %' AND status='error')"
      ).bind(spaceId).run();
      return Response.json({ removed: result.meta.changes === 1 });
    }
    if (url.pathname === "/__test/browser/qa-provisioning-messages" && request.method === "GET") {
      const spaceId = url.searchParams.get("spaceId") ?? "";
      if (!/^[0-9a-f-]{36}$/i.test(spaceId)) return Response.json({ error_code: "invalid_qa_space" }, { status: 400 });
      const space = await (env.PLATFORM_DB as D1Database).prepare(
        "SELECT 1 AS ok FROM spaces WHERE id=? AND tenant_id LIKE 'qa-%' AND name LIKE 'QA J2.2 %'"
      ).bind(spaceId).first();
      if (!space) return Response.json({ error_code: "qa_space_not_found" }, { status: 404 });
      const saved = await (env.PLATFORM_DB as D1Database).prepare(
        "SELECT payload_json FROM space_provisioning_outbox WHERE space_id=? AND tenant_id LIKE 'qa-%'"
      ).bind(spaceId).first<{ payload_json: string }>();
      return Response.json({ messages: fakeProvisioningMessages.get(spaceId) ?? [], savedIntent: saved ? JSON.parse(saved.payload_json) : null });
    }
    if (url.pathname === "/__test/browser/builder-reset-email" && request.method === "GET") {
      const email = (url.searchParams.get("email") ?? "").trim().toLowerCase();
      if (!/^j1-4-builder-[a-z0-9-]+@example\.test$/.test(email))
        return Response.json({ error_code: "invalid_builder_qa_account" }, { status: 400 });
      const user = await (env.PLATFORM_DB as D1Database).prepare(
        `SELECT u.id, o.status, o.provider_receipt_id
           FROM users AS u
           JOIN builder_password_reset_email_outbox AS o ON o.user_id=u.id
          WHERE lower(u.email)=? AND o.status='accepted'
          ORDER BY o.created_at DESC LIMIT 1`
      ).bind(email).first<{ id: string; status: string; provider_receipt_id: string | null }>();
      const message = builderResetMessages.get(email);
      if (!user || !message) return Response.json({ error_code: "builder_reset_email_not_accepted" }, { status: 404 });
      if (user.provider_receipt_id !== message.receiptId)
        return Response.json({ error_code: "builder_reset_email_receipt_mismatch" }, { status: 409 });
      return Response.json({ provider_accepted: true, status: user.status, provider_receipt_id: user.provider_receipt_id, body: message.body, subject: message.subject });
    }
    if (url.pathname === "/__test/browser/expire-builder-reset" && request.method === "POST") {
      const body = await request.json<{ email?: string }>().catch(() => ({}));
      const email = (body.email ?? "").trim().toLowerCase();
      if (!/^j1-4-builder-[a-z0-9-]+@example\.test$/.test(email))
        return Response.json({ error_code: "invalid_builder_qa_account" }, { status: 400 });
      const result = await (env.PLATFORM_DB as D1Database).prepare(
        `UPDATE builder_password_reset_tokens SET expires_at=datetime('now','-1 second')
          WHERE user_id=(SELECT id FROM users WHERE lower(email)=?) AND used_at IS NULL`
      ).bind(email).run();
      return Response.json({ expired: result.meta.changes === 1 });
    }
    if (url.pathname.startsWith("/__test/auth/") || url.pathname.startsWith("/v1/auth/")) {
      const authPath = url.pathname.replace(/^\/(?:__test\/auth|v1\/auth)/, "") || "/";
      const authInit: RequestInit = { method: request.method, headers: new Headers(request.headers) };
      if (request.method !== "GET" && request.method !== "HEAD") authInit.body = await request.arrayBuffer();
      const authRequest = new Request(new URL(authPath + url.search, request.url), authInit);
      const authEnv = {
        ...testEnv,
        JWT_SECRET: String(env.JWT_SECRET ?? "browser-runtime-test-jwt-secret"),
        BUILDER_DASHBOARD_URL: "http://127.0.0.1:3000",
        NOTIFICATIONS_WORKER: {
          fetch: async (notification: Request) => {
            const payload = await notification.json() as { to?: string; subject?: string; body?: string };
            const receiptId = `qa-auth-mail-${crypto.randomUUID()}`;
            if (payload.to) builderResetMessages.set(payload.to.trim().toLowerCase(), {
              body: payload.body ?? "", subject: payload.subject ?? "", receiptId,
            });
            return Response.json({ delivered: true, provider_receipt_id: receiptId });
          },
        },
      };
      return authWorker.fetch(authRequest, authEnv as never, ctx);
    }
    if (url.pathname === "/__runtime_ready")
      return Response.json({ ok: true });
    if (url.pathname === "/__test/browser/bootstrap" && request.method === "POST") {
      const tenantId = "tenant-project-bot-browser-test";
      const spaceId = "space-bot-e2e";
      const userId = "owner-project-bot-browser-test";
      const secret = String(env.PLATFORM_SECRET ?? "");
      const db = env.PLATFORM_DB as D1Database;
      await db.batch([
        db.prepare("INSERT OR REPLACE INTO orgs(id,name,owner_id,plan_tier,status) VALUES(?,?,?,'business','active')")
          .bind(tenantId, "Project Bot Browser Acceptance", userId),
        db.prepare("INSERT OR REPLACE INTO spaces(id,tenant_id,spacetype_id,name,status,config_json,product_slug) VALUES(?,?,? ,?,'active','{}',?)")
          .bind(spaceId, tenantId, "launchpad", "Project Bot Browser Acceptance", "launchpad-e2e"),
        db.prepare("INSERT OR REPLACE INTO products(id,tenant_id,spacetype_id,name,product_slug,status,config_json,created_at,updated_at) VALUES(?,?,?,?,'launchpad-e2e','active','{}',datetime('now'),datetime('now'))")
          .bind(spaceId, tenantId, "launchpad", "Project Bot Browser Acceptance"),
      ]);
      const token = await mintInternalToken(secret, tenantId);
      const callSpaces = (pathname: string, method: string, body?: unknown) => spacesWorker.fetch(new Request(`http://spaces${pathname}`, {
        method,
        headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId, "x-naelao-user-id": userId, "x-naelao-role": "owner", "x-naelao-internal-token": token },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }), env as never, ctx);
      const member = await callSpaces(`/spaces/${spaceId}/members`, "POST", { space_id: spaceId, user_id: userId, role: "owner" });
      if (!member.ok) return Response.json({ error: "space_member_seed_failed", status: member.status, body: await member.json().catch(() => null) }, { status: 500 });
      return Response.json({ tenantId, spaceId, userId });
    }
    if (url.pathname === "/__test/browser/qa-bootstrap" && request.method === "POST") {
      const runId = crypto.randomUUID();
      const tenantId = `qa-${runId}`;
      const spaceId = `qa-space-${runId}`;
      const memberSpaceId = `qa-member-space-${runId}`;
      const userId = `qa-owner-${runId}`;
      const productSlug = `qa-${runId}`;
      const db = env.PLATFORM_DB as D1Database;
      await db.batch([
        db.prepare("INSERT INTO orgs(id,name,owner_id,plan_tier,status) VALUES(?,?,?,'business','active')")
          .bind(tenantId, `QA browser ${runId}`, userId),
        db.prepare("INSERT INTO spaces(id,tenant_id,spacetype_id,name,status,config_json,product_slug) VALUES(?,?,? ,?,'active','{}',?)")
          .bind(spaceId, tenantId, "launchpad", `QA browser ${runId}`, productSlug),
        db.prepare("INSERT INTO spaces(id,tenant_id,spacetype_id,name,status,config_json,product_id) VALUES(?,?,?,?,'active','{}',?)")
          .bind(memberSpaceId, tenantId, "launchpad", `QA invitation Space ${runId}`, spaceId),
        db.prepare("INSERT INTO products(id,tenant_id,spacetype_id,name,product_slug,status,config_json,created_at,updated_at) VALUES(?,?,?,? ,?,'active','{}',datetime('now'),datetime('now'))")
          .bind(spaceId, tenantId, "launchpad", `QA browser ${runId}`, productSlug),
      ]);
      const token = await mintInternalToken(String(env.PLATFORM_SECRET ?? ""), tenantId);
      const member = await spacesWorker.fetch(new Request(`http://spaces/spaces/${spaceId}/members`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId, "x-naelao-user-id": userId, "x-naelao-role": "owner", "x-naelao-internal-token": token },
        body: JSON.stringify({ space_id: spaceId, user_id: userId, role: "owner" }),
      }), env as never, ctx);
      if (!member.ok) return Response.json({ error_code: "qa_space_member_seed_failed", status: member.status }, { status: 500 });
      return Response.json({ tenantId, spaceId, memberSpaceId, userId, productSlug });
    }
    if (url.pathname === "/__test/browser/qa-delete-space" && request.method === "POST") {
      const body = await request.json<{ spaceId?: string; tenantId?: string; userId?: string }>().catch(() => ({}));
      const tenantId = body.tenantId ?? "";
      const spaceId = body.spaceId ?? "";
      const userId = body.userId ?? "";
      if (!/^qa-[0-9a-f-]{36}$/i.test(tenantId) || !/^[0-9a-f-]{36}$/i.test(spaceId) || !/^qa-owner-[0-9a-f-]{36}$/i.test(userId))
        return Response.json({ error_code: "invalid_qa_space_delete" }, { status: 400 });
      const owned = await (env.PLATFORM_DB as D1Database).prepare(
        `SELECT s.id FROM spaces s JOIN orgs o ON o.id=s.tenant_id
          WHERE s.id=? AND s.tenant_id=? AND o.owner_id=? AND s.status!='deleted' AND s.name LIKE 'QA J2.6 Delete %'`
      ).bind(spaceId, tenantId, userId).first();
      if (!owned) return Response.json({ error_code: "qa_space_not_found" }, { status: 404 });
      const token = await mintInternalToken(String(env.PLATFORM_SECRET ?? ""), tenantId);
      const result = await spacesWorker.fetch(new Request(`http://spaces/spaces/${encodeURIComponent(spaceId)}`, {
        method: "DELETE",
        headers: { "x-naelao-tenant-id": tenantId, "x-naelao-user-id": userId, "x-naelao-role": "owner", "x-naelao-internal-token": token },
      }), testEnv as never, ctx);
      return Response.json(await result.json().catch(() => ({ error_code: "qa_delete_invalid_json" })), { status: result.status });
    }
    if (url.pathname === "/__test/browser/qa-erasure-start" && request.method === "POST") {
      const body = await request.json<{ tenantId?: string; userId?: string }>().catch(() => ({}));
      const tenantId = body.tenantId ?? "";
      const userId = body.userId ?? "";
      if (!/^qa-[0-9a-f-]{36}$/i.test(tenantId) || !/^qa-owner-[0-9a-f-]{36}$/i.test(userId))
        return Response.json({ error_code: "invalid_qa_erasure_scope" }, { status: 400 });
      const owner = await (env.PLATFORM_DB as D1Database).prepare(
        "SELECT id FROM orgs WHERE id=? AND owner_id=? AND status='active' AND suspension_reason IS NULL"
      ).bind(tenantId, userId).first();
      if (!owner) return Response.json({ error_code: "qa_erasure_owner_not_found" }, { status: 404 });
      const messages: Array<Record<string, unknown>> = [];
      const erasureEnv = { ...testEnv, EVENTS_QUEUE: { send: async (message: Record<string, unknown>) => { messages.push(structuredClone(message)); } } };
      const token = await mintInternalToken(String(env.PLATFORM_SECRET ?? ""), tenantId);
      const started = await spacesWorker.fetch(new Request("http://spaces/builder/erasure", {
        method: "POST",
        headers: { "content-type": "application/json", "x-naelao-tenant-id": tenantId, "x-naelao-user-id": userId, "x-naelao-role": "owner", "x-naelao-internal-token": token },
        body: JSON.stringify({ reason: "J2.6 local browser fixture" }),
      }), erasureEnv as never, ctx);
      const result = await started.json().catch(() => ({} as Record<string, unknown>)) as Record<string, unknown>;
      if (!started.ok || typeof result.request_id !== "string") return Response.json(result, { status: started.status });
      const outbox = await (env.PLATFORM_DB as D1Database).prepare(
        "SELECT status FROM gdpr_erasure_outbox WHERE request_id=? AND tenant_id=?"
      ).bind(result.request_id, tenantId).first<{ status: string }>();
      return Response.json({ ...result, outbox_status: outbox?.status ?? null, queued: messages.length,
        message_type: messages[0]?.type ?? null, message_request_id: messages[0]?.requestId ?? null });
    }
    if (url.pathname === "/__test/browser/qa-erasure-cancel" && request.method === "POST") {
      const body = await request.json<{ tenantId?: string; userId?: string; requestId?: string }>().catch(() => ({}));
      const tenantId = body.tenantId ?? "";
      const userId = body.userId ?? "";
      const requestId = body.requestId ?? "";
      if (!/^qa-[0-9a-f-]{36}$/i.test(tenantId) || !/^qa-owner-[0-9a-f-]{36}$/i.test(userId) || !/^[0-9a-f-]{36}$/i.test(requestId))
        return Response.json({ error_code: "invalid_qa_erasure_cancel" }, { status: 400 });
      const token = await mintInternalToken(String(env.PLATFORM_SECRET ?? ""), tenantId);
      const cancelled = await spacesWorker.fetch(new Request(`http://spaces/builder/erasure/${encodeURIComponent(requestId)}`, {
        method: "DELETE",
        headers: { "x-naelao-tenant-id": tenantId, "x-naelao-user-id": userId, "x-naelao-role": "owner", "x-naelao-internal-token": token },
      }), testEnv as never, ctx);
      return Response.json(await cancelled.json().catch(() => ({ error_code: "qa_cancel_invalid_json" })), { status: cancelled.status });
    }
    if (url.pathname === "/__test/browser/qa-product-membership" && request.method === "POST") {
      const body = await request.json<{ spaceId?: string; endUserId?: string }>().catch(() => ({}));
      const memberSpaceId = body.spaceId ?? "";
      const endUserId = body.endUserId ?? "";
      if (!/^qa-member-space-[0-9a-f-]{36}$/i.test(memberSpaceId) || !/^[0-9a-f-]{36}$/i.test(endUserId))
        return Response.json({ error_code: "invalid_qa_membership" }, { status: 400 });
      const inserted = await (env.PLATFORM_DB as D1Database).prepare(
        `INSERT INTO space_members(id,space_id,tenant_id,end_user_id,email,display_name,role,created_at)
         SELECT lower(hex(randomblob(16))),s.id,s.tenant_id,u.end_user_id,u.email,u.display_name,'owner',datetime('now')
           FROM spaces s JOIN products p ON p.id=s.product_id AND p.tenant_id=s.tenant_id
           JOIN product_end_users u ON u.product_space_id=p.id AND u.end_user_id=?
          WHERE s.id=? AND s.tenant_id LIKE 'qa-%' AND s.product_id IS NOT NULL
            AND u.email_verified_at IS NOT NULL AND u.suspended_at IS NULL AND u.deleted_at IS NULL AND u.erasure_started_at IS NULL
         ON CONFLICT(space_id,end_user_id) DO NOTHING
         RETURNING end_user_id`
      ).bind(endUserId, memberSpaceId).first();
      return Response.json({ seeded: inserted !== null });
    }
    if (url.pathname === "/__test/browser/space-invitation-email" && request.method === "GET") {
      const spaceId = url.searchParams.get("spaceId") ?? "";
      const invitationId = url.searchParams.get("invitationId") ?? "";
      if (!/^qa-member-space-[0-9a-f-]{36}$/i.test(spaceId) || !/^[0-9a-f-]{36}$/i.test(invitationId))
        return Response.json({ error_code: "invalid_qa_invitation" }, { status: 400 });
      const row = await (env.PLATFORM_DB as D1Database).prepare(
        `SELECT o.status,o.provider_receipt_id FROM space_member_invitation_email_outbox o
         JOIN space_member_invitations i ON i.id=o.invitation_id AND i.tenant_id=o.tenant_id AND i.space_id=o.space_id
         WHERE o.space_id=? AND o.invitation_id=?`
      ).bind(spaceId, invitationId).first<{ status: string; provider_receipt_id: string | null }>();
      const mail = spaceInvitationMessages.get(invitationId);
      if (!row || row.status !== "accepted" || !mail)
        return Response.json({ error_code: "space_invitation_email_not_accepted" }, { status: 404 });
      if (row.provider_receipt_id !== mail.receiptId)
        return Response.json({ error_code: "space_invitation_email_receipt_mismatch" }, { status: 409 });
      return Response.json({ provider_accepted: true, status: row.status, provider_receipt_id: row.provider_receipt_id,
        subject: mail.subject, body: mail.body });
    }
    if (url.pathname === "/__test/browser/verification-email" && request.method === "GET") {
      const spaceId = url.searchParams.get("spaceId") ?? "";
      const endUserId = url.searchParams.get("endUserId") ?? "";
      if (!/^qa-space-[0-9a-f-]{36}$/i.test(spaceId) || !/^[0-9a-f-]{36}$/i.test(endUserId))
        return Response.json({ error_code: "invalid_qa_account" }, { status: 400 });
      const row = await (env.PLATFORM_DB as D1Database).prepare(
        `SELECT outbox.status, outbox.provider_receipt_id, outbox.encrypted_payload,
                (SELECT COUNT(*) FROM product_auth_email_outbox AS accepted
                  WHERE accepted.product_space_id=outbox.product_space_id
                    AND accepted.end_user_id=outbox.end_user_id
                    AND accepted.message_kind='email_verification' AND accepted.status='accepted') AS accepted_count
         FROM product_auth_email_outbox AS outbox
         JOIN email_verification_tokens AS token ON token.id=outbox.token_id
         WHERE outbox.product_space_id=? AND outbox.end_user_id=? AND outbox.message_kind='email_verification'
         ORDER BY outbox.created_at DESC LIMIT 1`
      ).bind(spaceId, endUserId).first<{ status: string; provider_receipt_id: string | null; encrypted_payload: string; accepted_count: number }>();
      if (!row) return Response.json({ error_code: "verification_email_not_found" }, { status: 404 });
      if (row.status !== "accepted") return Response.json({ error_code: "verification_email_not_accepted", status: row.status }, { status: 409 });
      const payload = await decryptProductAuthEmailPayload(String(env.PLATFORM_SECRET ?? ""), row.encrypted_payload);
      return Response.json({ provider_accepted: true, status: row.status, accepted_count: row.accepted_count, provider_receipt_id: row.provider_receipt_id, token: payload.token, verify_url: payload.verify_url ?? null });
    }
    if (url.pathname === "/__test/browser/password-reset-email" && request.method === "GET") {
      const spaceId = url.searchParams.get("spaceId") ?? "";
      const endUserId = url.searchParams.get("endUserId") ?? "";
      if (!/^qa-space-[0-9a-f-]{36}$/i.test(spaceId) || !/^[0-9a-f-]{36}$/i.test(endUserId))
        return Response.json({ error_code: "invalid_qa_account" }, { status: 400 });
      const row = await (env.PLATFORM_DB as D1Database).prepare(
        `SELECT outbox.status, outbox.provider_receipt_id, outbox.encrypted_payload
         FROM product_auth_email_outbox AS outbox
         JOIN password_reset_tokens AS token ON token.id=outbox.token_id
         WHERE outbox.product_space_id=? AND outbox.end_user_id=? AND outbox.message_kind='password_reset'
         ORDER BY outbox.created_at DESC LIMIT 1`
      ).bind(spaceId, endUserId).first<{ status: string; provider_receipt_id: string | null; encrypted_payload: string }>();
      if (!row) return Response.json({ error_code: "password_reset_email_not_found" }, { status: 404 });
      if (row.status !== "accepted") return Response.json({ error_code: "password_reset_email_not_accepted", status: row.status }, { status: 409 });
      const payload = await decryptProductAuthEmailPayload(String(env.PLATFORM_SECRET ?? ""), row.encrypted_payload);
      return Response.json({ provider_accepted: true, status: row.status, provider_receipt_id: row.provider_receipt_id, token: payload.token, reset_url: payload.reset_url ?? null });
    }
    if (url.pathname === "/__test/browser/expire-password-reset" && request.method === "POST") {
      const body = await request.json<{ spaceId?: string; endUserId?: string }>().catch(() => ({}));
      const spaceId = body.spaceId ?? "";
      const endUserId = body.endUserId ?? "";
      if (!/^qa-space-[0-9a-f-]{36}$/i.test(spaceId) || !/^[0-9a-f-]{36}$/i.test(endUserId))
        return Response.json({ error_code: "invalid_qa_account" }, { status: 400 });
      const updated = await (env.PLATFORM_DB as D1Database).prepare(
        `UPDATE password_reset_tokens SET expires_at=datetime('now','-1 second')
         WHERE id=(SELECT token_id FROM product_auth_email_outbox WHERE product_space_id=? AND end_user_id=?
           AND message_kind='password_reset' ORDER BY created_at DESC LIMIT 1) AND used_at IS NULL`
      ).bind(spaceId, endUserId).run();
      return Response.json({ expired: updated.meta.changes === 1 });
    }
    if (url.pathname === "/__test/browser/platform-roster-check" && request.method === "POST") {
      const body = await request.json<{ endUserId?: string }>().catch(() => ({}));
      const tenantId = "tenant-project-bot-browser-test";
      const spaceId = "space-bot-e2e";
      const ownerId = "owner-project-bot-browser-test";
      const secret = String(env.PLATFORM_SECRET ?? "");
      const response = await spacesWorker.fetch(new Request(`http://spaces/spaces/${spaceId}/members`, {
        headers: { "x-naelao-tenant-id": tenantId, "x-naelao-user-id": ownerId, "x-naelao-role": "owner", "x-naelao-internal-token": await mintInternalToken(secret, tenantId) },
      }), env as never, ctx);
      if (!response.ok) return Response.json({ error_code: "platform_roster_unavailable" }, { status: 503 });
      const roster = await response.json<{ data?: Array<{ user_id?: string }> }>();
      return Response.json({ is_platform_collaborator: (roster.data ?? []).some(member => member.user_id === body.endUserId) });
    }
    if (url.pathname === "/__test/browser/suspend-product-user" && request.method === "POST") {
      const body = await request.json<{ endUserId?: string }>().catch(() => ({}));
      if (!body.endUserId || !/^[0-9a-f-]{36}$/i.test(body.endUserId)) return Response.json({ error_code: "invalid_user" }, { status: 400 });
      const result = await (env.PLATFORM_DB as D1Database).prepare(
        "UPDATE product_end_users SET suspended_at=datetime('now') WHERE product_space_id='space-bot-e2e' AND end_user_id=? AND suspended_at IS NULL"
      ).bind(body.endUserId).run();
      // Triggers of the same statement (sign-in generation, its journal) count as changes too.
      return Response.json({ suspended: result.meta.changes >= 1 });
    }
    if (url.pathname === "/__test/browser/space-hierarchy" && request.method === "POST") {
      const body = await request.json<{ spaceId?: string }>().catch(() => ({}));
      if (!body.spaceId || !/^[0-9a-f-]{36}$/i.test(body.spaceId)) return Response.json({ error_code: "invalid_scope" }, { status: 400 });
      const row = await (env.PLATFORM_DB as D1Database).prepare(
        "SELECT product_id, parent_space_id, depth FROM spaces WHERE id=? AND tenant_id='tenant-project-bot-browser-test'"
      ).bind(body.spaceId).first();
      return row ? Response.json(row) : Response.json({ error_code: "not_found" }, { status: 404 });
    }
    if (url.pathname === "/__test/browser/suspend-space-member" && request.method === "POST") {
      const body = await request.json<{ spaceId?: string; endUserId?: string }>().catch(() => ({}));
      if (!body.spaceId || !body.endUserId || !/^[0-9a-f-]{36}$/i.test(body.spaceId) || !/^[0-9a-f-]{36}$/i.test(body.endUserId))
        return Response.json({ error_code: "invalid_scope" }, { status: 400 });
      const result = await (env.PLATFORM_DB as D1Database).prepare(
        `UPDATE space_members SET suspended_at=datetime('now') WHERE space_id=? AND end_user_id=? AND suspended_at IS NULL
         AND EXISTS (SELECT 1 FROM spaces s WHERE s.id=space_members.space_id AND s.tenant_id='tenant-project-bot-browser-test' AND s.product_id='space-bot-e2e')`
      ).bind(body.spaceId, body.endUserId).run();
      return Response.json({ suspended: result.meta.changes >= 1 });
    }
    if (url.pathname === "/__test/blackboard-scale-seed" && request.method === "POST") {
      const body = await request.json<{ tenantId?: string; spaceId?: string; count?: number }>().catch(() => ({}));
      const tenantId = body.tenantId ?? "";
      const spaceId = body.spaceId ?? "";
      const count = body.count ?? 0;
      if (!/^[A-Za-z0-9._:-]{1,160}$/.test(tenantId) || !/^[A-Za-z0-9._:-]{1,160}$/.test(spaceId) || !Number.isInteger(count) || count < 1 || count > 10_000)
        return Response.json({ error_code: "invalid_scale_seed" }, { status: 400 });
      const secret = String(env.PLATFORM_SECRET ?? "");
      const namespace = env.SPACE_DO as DurableObjectNamespace;
      const stub = namespace.get(namespace.idFromName(await getDOName("space", spaceId, tenantId, secret)));
      const projectsResponse = await stub.fetch(new Request("http://space-do/__test/seed-blackboard-projects", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ spaceId, count }),
      }));
      const projects = await projectsResponse.json().catch(() => null) as { seeded_projects?: number; error_code?: string } | null;
      if (!projectsResponse.ok || projects?.seeded_projects !== count)
        return Response.json({ error_code: projects?.error_code ?? "project_fixture_seed_failed", status: projectsResponse.status }, { status: 500 });

      const db = env.PLATFORM_DB as D1Database;
      const timestamp = new Date().toISOString();
      for (let offset = 0; offset < count; offset += 100) {
        const statements = [];
        for (let index = offset; index < Math.min(offset + 100, count); index++) {
          const projectId = `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
          const reference = `ref${String(index).padStart(5, "0")}`;
          statements.push(db.prepare(`INSERT OR REPLACE INTO space_blackboard_cards
            (tenant_id,space_id,project_id,summary,capabilities_json,evidence_json,updated_at) VALUES(?,?,?,?,?,?,?)`)
            .bind(tenantId, spaceId, projectId, `Synthetic shared project reference ${reference}`, "[]", "[]", timestamp));
        }
        await db.batch(statements);
      }
      return Response.json({ seeded_projects: projects.seeded_projects, seeded_cards: count });
    }
    if (url.pathname === "/__test/blackboard-scale-search-snapshot" && request.method === "POST") {
      const body = await request.json<{ tenantId?: string; spaceId?: string; userId?: string; query?: string; projectId?: string }>().catch(() => ({}));
      const tenantId = body.tenantId ?? "";
      const spaceId = body.spaceId ?? "";
      const userId = body.userId ?? "";
      const query = body.query ?? "";
      const projectId = body.projectId ?? "";
      if (!/^[A-Za-z0-9._:-]{1,160}$/.test(tenantId) || !/^[A-Za-z0-9._:-]{1,160}$/.test(spaceId) || !/^[A-Za-z0-9._:-]{1,160}$/.test(userId) || !query || query.length > 100 || !/^[0-9a-f-]{36}$/i.test(projectId))
        return Response.json({ error_code: "invalid_scale_search" }, { status: 400 });

      // Experimental path: use the real authenticated project listing once, then intersect the
      // card query with that visibility set before reporting a match. No card content is returned.
      const started = performance.now();
      const visibilityStarted = performance.now();
      const projectResponse = await spacesWorker.fetch(new Request(`http://spaces/spaces/${encodeURIComponent(spaceId)}/projects`, {
        headers: {
          "x-naelao-tenant-id": tenantId,
          "x-naelao-user-id": userId,
          "x-naelao-role": "owner",
          "x-naelao-internal-token": await mintInternalToken(String(env.PLATFORM_SECRET), tenantId),
        },
      }), env as never, ctx);
      if (!projectResponse.ok) return Response.json({ error_code: "visibility_resolution_failed", status: projectResponse.status }, { status: 503 });
      const projectPayload = await projectResponse.json() as { data?: Array<{ id?: string }> };
      const visibleIds = new Set((projectPayload.data ?? []).flatMap(project => typeof project.id === "string" ? [project.id] : []));
      const visibilityMs = Math.round(performance.now() - visibilityStarted);

      const cardsStarted = performance.now();
      const db = env.PLATFORM_DB as D1Database;
      const cards = await db.prepare("SELECT project_id,summary FROM space_blackboard_cards WHERE tenant_id=? AND space_id=? ORDER BY project_id")
        .bind(tenantId, spaceId).all<{ project_id: string; summary: string }>();
      const cardQueryMs = Math.round(performance.now() - cardsStarted);
      const matchStarted = performance.now();
      const visibleCardCount = cards.results.reduce((count, card) => count + Number(visibleIds.has(card.project_id)), 0);
      const found = cards.results.some(card => card.project_id === projectId && visibleIds.has(card.project_id) && card.summary.includes(query));
      return Response.json({
        found,
        visible_project_count: visibleIds.size,
        cards_scanned: cards.results.length,
        visible_card_count: visibleCardCount,
        visibility_ms: visibilityMs,
        card_query_ms: cardQueryMs,
        intersect_ms: Math.round(performance.now() - matchStarted),
        elapsed_ms: Math.round(performance.now() - started),
        evidence_class: "test-only-single-snapshot-hypothesis",
      });
    }
    const routerEnv = {
      ...testEnv,
      SPACES_WORKER: { fetch: (upstream: Request) => spacesWorker.fetch(upstream, testEnv as never, ctx) },
    };
    // Browser product API requests exercise Router auth/session handling. The runtime acceptance
    // harness also calls Spaces' internal worker routes directly; preserve that boundary rather
    // than exposing internal `/spaces/*` routes through Router.
    return url.pathname.startsWith("/v1/")
      ? routerWorker.fetch(request, routerEnv as never, ctx)
      : spacesWorker.fetch(request, testEnv as never, ctx);
  },
};
