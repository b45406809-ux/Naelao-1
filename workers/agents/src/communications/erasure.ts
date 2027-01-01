import type { AgentsEnv } from "../index.js";
import { mintInternalToken, readBoundedResponseJson, upgradeInternalRequest } from "@naelao/http";
import { traced } from "@naelao/tracing";

type ErasedAgentMailAccount = { id: string; agentport_account_id: string | null };

async function revokeAgentMailAccounts(env: AgentsEnv, tenantId: string, accounts: ErasedAgentMailAccount[]) {
  const uniqueIds = [...new Set(accounts.flatMap(account => account.agentport_account_id ? [account.agentport_account_id] : []))];
  for (const accountId of uniqueIds) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(accountId) || !env.AGENTPORT_WORKER)
      throw new Error("agentmail_erasure_agentport_revoke_unavailable");
    let response: Response;
    try {
      response = await traced(env.AGENTPORT_WORKER).fetch(await upgradeInternalRequest(new Request(
        `https://agentport.internal/internal/agentport/accounts/${encodeURIComponent(accountId)}/revoke`,
        { method: "POST", headers: { "content-type": "application/json", "x-agentport-tenant-id": tenantId,
          "x-agentport-actor-role": "client_system", "x-agentport-actor-id": tenantId,
          "x-agentport-internal-token": await mintInternalToken(env.PLATFORM_SECRET, tenantId) }, body: "{}" },
      ), env.PLATFORM_SECRET));
    } catch { throw new Error("agentmail_erasure_agentport_revoke_unconfirmed"); }
    const result = await readBoundedResponseJson<{ revoked?: unknown }>(response, 64 * 1024)
      .catch(() => ({} as { revoked?: unknown }));
    if (!response.ok || result.revoked !== true)
      throw new Error("agentmail_erasure_agentport_revoke_unconfirmed");
  }
}

export async function eraseCommunicationIdentities(
  env: AgentsEnv,
  tenantId: string,
  spaceId: string,
  userId?: string,
  includeChildren = false
) {
  const owned = await env.PLATFORM_DB.prepare(
    "SELECT id FROM spaces WHERE id=? AND tenant_id=?"
  )
    .bind(spaceId, tenantId)
    .first();
  if (!owned) throw new Error("communication_erasure_scope_mismatch");
  const coordinationSpaces = await env.PLATFORM_DB.prepare(
    `SELECT id FROM spaces WHERE tenant_id=? AND ${includeChildren ? "(id=? OR product_id=?)" : "id=?"}`
  )
    .bind(tenantId, spaceId, ...(includeChildren ? [spaceId] : []))
    .all<{ id: string }>();
  for (const space of coordinationSpaces.results) {
    for (const table of [
      "assistant_active_voice_endpoints",
      "assistant_approval_decisions",
    ]) {
      await env.PLATFORM_DB.prepare(
        `DELETE FROM ${table} WHERE tenant_id=? AND space_id=? ${userId ? "AND user_id=?" : ""}`
      )
        .bind(tenantId, space.id, ...(userId ? [userId] : []))
        .run();
    }
    for (const table of [
      "assistant_delivery_preferences",
      "assistant_channel_conversations",
    ]) {
      await env.PLATFORM_DB.prepare(
        `DELETE FROM ${table} WHERE identity_id IN (SELECT id FROM assistant_communication_identities WHERE tenant_id=? AND space_id=?) ${userId ? "AND user_id=?" : ""}`
      )
        .bind(tenantId, space.id, ...(userId ? [userId] : []))
        .run();
    }
    for (;;) {
      const payloads = await env.PLATFORM_DB.prepare(
        `SELECT r.identity_id,r.user_id,r.event_id,r.message_key FROM assistant_delivery_receipts r JOIN assistant_communication_identities i ON i.id=r.identity_id WHERE i.tenant_id=? AND i.space_id=? ${userId ? "AND r.user_id=?" : ""} ORDER BY r.identity_id,r.user_id,r.event_id LIMIT 100`
      )
        .bind(tenantId, space.id, ...(userId ? [userId] : []))
        .all<{
          identity_id: string;
          user_id: string;
          event_id: string;
          message_key: string | null;
        }>();
      if (!payloads.results.length) break;
      const { coordinationHash } = await import("./approval-decisions.js");
      for (const row of payloads.results) {
        const id =
          "delivery-" +
          (await coordinationHash(JSON.stringify([row.user_id, row.event_id])));
        const expected = `spaces/${space.id}/communications/${row.identity_id}/${id}.json`;
        if (row.message_key) {
          if (row.message_key !== expected || !env.SCRIPTS_R2)
            throw new Error("delivery_erasure_scope_mismatch");
          await env.SCRIPTS_R2.delete(row.message_key);
        }
        await env.PLATFORM_DB.prepare(
          "DELETE FROM assistant_delivery_receipts WHERE identity_id=? AND user_id=? AND event_id=?"
        )
          .bind(row.identity_id, row.user_id, row.event_id)
          .run();
      }
    }
  }
  // Learning can be used with email disabled, so it cannot depend on a mailbox existing.
  if (env.SCRIPTS_R2) {
    const learningSpaces = await env.PLATFORM_DB.prepare(
      `SELECT id FROM spaces WHERE tenant_id=? AND ${includeChildren ? "(id=? OR product_id=?)" : "id=?"}`
    )
      .bind(tenantId, spaceId, ...(includeChildren ? [spaceId] : []))
      .all<{ id: string }>();
    for (const space of learningSpaces.results) {
      let cursor: string | undefined;
      const seen = new Set<string>();
      do {
        const page = await env.SCRIPTS_R2.list({
          prefix: `spaces/${space.id}/assistant-learning/`,
          limit: 100,
          ...(cursor ? { cursor } : {}),
        });
        const keys = page.objects
          .filter(
            (object) => !userId || object.key.includes(`/users/${userId}/`)
          )
          .map((object) => object.key);
        if (keys.length) await env.SCRIPTS_R2.delete(keys);
        if (!page.truncated) break;
        if (!page.cursor || seen.has(page.cursor))
          throw new Error("learning_erasure_cursor_invalid");
        seen.add(page.cursor);
        cursor = page.cursor;
      } while (cursor);
    }
  } else throw new Error("learning_storage_erasure_unavailable");
  for (;;) {
    const { results } = await env.PLATFORM_DB.prepare(
      `SELECT id,space_id FROM assistant_communication_identities WHERE tenant_id=? AND ${includeChildren ? "space_id IN (SELECT id FROM spaces WHERE id=? OR product_id=?)" : "space_id=?"} ${userId ? "AND project_id IS NULL AND owner_user_id=?" : ""} ORDER BY id LIMIT 100`
    )
      .bind(
        tenantId,
        spaceId,
        ...(includeChildren ? [spaceId] : []),
        ...(userId ? [userId] : [])
      )
      .all<{ id: string; space_id: string }>();
    if (!results.length) break;
    if (!env.SCRIPTS_R2)
      throw new Error("communication_storage_erasure_unavailable");
    for (const identity of results) {
      await (
        await import("./phone-lifecycle.js")
      ).detachAssistantPhonesForErasure(env, identity.id);
      const mailAccounts = await env.PLATFORM_DB.prepare(`SELECT id,agentport_account_id FROM assistant_agentmail_accounts
        WHERE tenant_id=? AND space_id=? AND assistant_identity_id=? ${userId ? "AND owner_user_id=?" : ""} ORDER BY id`)
        .bind(tenantId, identity.space_id, identity.id, ...(userId ? [userId] : []))
        .all<ErasedAgentMailAccount>();
      await revokeAgentMailAccounts(env, tenantId, mailAccounts.results);
      if (mailAccounts.results.length) {
        const at = new Date().toISOString();
        await env.PLATFORM_DB.batch(mailAccounts.results.flatMap(account => [
          env.PLATFORM_DB.prepare(`UPDATE assistant_agentmail_accounts SET status='retired',email_address='erased',
            inbox_id='erased:'||id,credential_ciphertext=NULL,credential_iv=NULL,agentmail_webhook_id=NULL,
            agentmail_webhook_secret_ciphertext=NULL,agentmail_webhook_secret_iv=NULL,agentport_subscription_id=NULL,
            agentport_webhook_secret_ciphertext=NULL,agentport_webhook_secret_iv=NULL,agentport_account_id=NULL,updated_at=?
            WHERE id=? AND tenant_id=? AND space_id=? AND assistant_identity_id=? ${userId ? "AND owner_user_id=?" : ""}`)
            .bind(at, account.id, tenantId, identity.space_id, identity.id, ...(userId ? [userId] : [])),
          env.PLATFORM_DB.prepare(`UPDATE managed_service_accounts SET lifecycle_state='retired',credential_ref=NULL,
            agentport_account_id=NULL,provider_resource_ref='erased:'||id,provider_account_ref=NULL,metadata_json='{"erased":true}',updated_at=?
            WHERE id=? AND tenant_id=? AND provider='agentmail'`).bind(at, account.id, tenantId),
        ]));
      }
      await env.PLATFORM_DB.prepare(
        "UPDATE assistant_communication_identities SET status='erasing' WHERE id=? AND tenant_id=?"
      )
        .bind(identity.id, tenantId)
        .run();
      let cursor: string | undefined;
      const seen = new Set<string>();
      do {
        const page = await env.SCRIPTS_R2.list({
          prefix: `spaces/${identity.space_id}/communications/${identity.id}/`,
          limit: 100,
          ...(cursor ? { cursor } : {}),
        });
        if (page.objects.length)
          await env.SCRIPTS_R2.delete(page.objects.map((o) => o.key));
        if (!page.truncated) break;
        if (!page.cursor || seen.has(page.cursor))
          throw new Error("communication_erasure_cursor_invalid");
        seen.add(page.cursor);
        cursor = page.cursor;
      } while (cursor);
      await env.PLATFORM_DB.prepare(
        "DELETE FROM assistant_communication_identities WHERE id=? AND tenant_id=?"
      )
        .bind(identity.id, tenantId)
        .run();
    }
  }
  if (userId)
    await env.PLATFORM_DB.prepare(
      "DELETE FROM assistant_communication_controllers WHERE user_id=? AND identity_id IN (SELECT id FROM assistant_communication_identities WHERE tenant_id=?)"
    )
      .bind(userId, tenantId)
      .run();
}
export async function sweepAssistantCommunications(env: AgentsEnv) {
  await (await import("./phone-lifecycle.js")).sweepAssistantPhoneHistory(env);
  await env.PLATFORM_DB.prepare(
    "DELETE FROM assistant_mail_ingress_usage WHERE day<date('now','-35 days')"
  ).run();
  await env.PLATFORM_DB.prepare(
    "UPDATE assistant_verification_waits SET secret_json=NULL,status='expired' WHERE expires_at<=? AND status IN ('waiting','received','ambiguous')"
  )
    .bind(new Date().toISOString())
    .run();
  await env.PLATFORM_DB.prepare(
    "DELETE FROM assistant_command_tokens WHERE expires_at<=?"
  )
    .bind(new Date().toISOString())
    .run();
  if (!env.SCRIPTS_R2) return;
  const { results } = await env.PLATFORM_DB.prepare(
    "SELECT m.id,m.body_key,i.space_id,i.id AS identity_id FROM assistant_communication_messages m JOIN assistant_communication_identities i ON i.id=m.identity_id WHERE m.created_at<datetime('now','-30 days') ORDER BY m.created_at,m.id LIMIT 200"
  ).all<{
    id: string;
    body_key: string;
    space_id: string;
    identity_id: string;
  }>();
  for (const row of results) {
    const prefix = `spaces/${row.space_id}/communications/${row.identity_id}/`;
    if (row.body_key !== prefix + row.id + ".json")
      throw new Error("communication_retention_scope_mismatch");
    const attachments = await env.SCRIPTS_R2.list({
      prefix: prefix + row.id + "-a",
      limit: 20,
    });
    if (attachments.truncated)
      throw new Error("communication_attachment_count_invalid");
    await env.SCRIPTS_R2.delete([
      row.body_key,
      ...attachments.objects.map((o) => o.key),
    ]);
    await env.PLATFORM_DB.prepare(
      "DELETE FROM assistant_communication_messages WHERE id=? AND identity_id=?"
    )
      .bind(row.id, row.identity_id)
      .run();
  }
}
