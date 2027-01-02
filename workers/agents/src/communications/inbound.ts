import type { AgentsEnv } from "../index.js";
import {
  parseCloudflareEmail,
  hashEmailAddress,
  MAX_INBOUND_EMAIL_BYTES,
} from "../channels/cloudflare-email.js";
import {
  channelPreferences,
  scopeAccess,
  storeBody,
  type CommunicationIdentity,
  type CommunicationScope,
  REPLY_TOKEN_LENGTH,
} from "./core.js";
import { dispatchCommunicationCommand } from "./routes.js";
// D12b.8.1-3: pure modules built by lane L in workers/email/src (no worker-specific imports).
import { botReplyAllowed, classifyAutoReply, looksLikeMachineLoop } from "../../../email/src/loop-guard.js";
import { CLOUDFLARE_AUTHSERV_ID, parseAuthenticationResults, senderVerified } from "../../../email/src/auth-results.js";
import { stripQuotedText } from "../../../email/src/quote-strip.js";
import { tracedQueue } from "@naelao/tracing";
/** Returns false without consuming the stream when the address belongs to the legacy reply path. */
/** Whether Naelao ever issued this address: a bot's, an alias, an older agent address or a reply address. Any
 *  status counts, so a disabled bot's or an expired reply's mail is never passed on to the domain's owner. */
export async function isNaelaoAddress(to: string, env: AgentsEnv): Promise<boolean> {
  const recipient = to.trim().toLowerCase(), at = recipient.lastIndexOf("@");
  if (at < 1) return false;
  const full = await hashEmailAddress(recipient);
  const base = await hashEmailAddress(recipient.slice(0, at).split("+")[0] + recipient.slice(at));
  const tables = ["assistant_communication_identities", "assistant_communication_aliases", "agent_email_addresses", "project_agent_email_addresses", "email_reply_routes"];
  for (const table of tables) {
    if (await env.PLATFORM_DB.prepare(`SELECT 1 AS found FROM ${table} WHERE address_hash IN (?,?) LIMIT 1`).bind(full, base).first()) return true;
  }
  return false;
}

export async function receiveAssistantEmail(
  message: ForwardableEmailMessage,
  env: AgentsEnv
): Promise<boolean> {
  const recipient = message.to.trim().toLowerCase(),
    at = recipient.lastIndexOf("@"),
    local = recipient.slice(0, at),
    base = local.split("+")[0] + recipient.slice(at);
  if (at < 1) return false;
  let identity = await env.PLATFORM_DB.prepare(
    "SELECT * FROM assistant_communication_identities WHERE address_hash=? AND status='active' AND email_status IN ('configured','ready')"
  )
    .bind(await hashEmailAddress(base))
    .first<CommunicationIdentity>();
  if (!identity) {
    identity = await env.PLATFORM_DB.prepare(
      "SELECT i.* FROM assistant_communication_aliases a JOIN assistant_communication_identities i ON i.id=a.identity_id WHERE a.address_hash=? AND i.status='active'"
    )
      .bind(await hashEmailAddress(base))
      .first<CommunicationIdentity>();
  }
  if (!identity) {
    const legacy = await env.PLATFORM_DB.prepare(
      "SELECT tenant_id,space_id,project_id FROM project_agent_email_addresses WHERE address_hash=? AND status='active' UNION ALL SELECT tenant_id,space_id,NULL AS project_id FROM agent_email_addresses WHERE address_hash=? AND status='active' LIMIT 1"
    )
      .bind(await hashEmailAddress(base), await hashEmailAddress(base))
      .first<{
        tenant_id: string;
        space_id: string;
        project_id: string | null;
      }>();
    if (legacy) {
      const owner = await env.PLATFORM_DB.prepare(
        "SELECT created_by FROM spaces WHERE id=? AND tenant_id=? AND status='active'"
      )
        .bind(legacy.space_id, legacy.tenant_id)
        .first<{ created_by: string | null }>();
      if (owner?.created_by) {
        try {
          const { ensureIdentity } = await import("./core.js");
          identity = await ensureIdentity(env, {
            tenantId: legacy.tenant_id,
            spaceId: legacy.space_id,
            userId: owner.created_by,
            role: "owner",
            ...(legacy.project_id ? { projectId: legacy.project_id } : {}),
          });
          await env.PLATFORM_DB.prepare(
            "INSERT OR IGNORE INTO assistant_communication_aliases(address_hash,identity_id) VALUES(?,?)"
          )
            .bind(await hashEmailAddress(base), identity.id)
            .run();
        } catch {
          /* Unknown ownership cannot grant a mailbox. */
        }
      }
    }
  }
  if (!identity) return false;
  const scope: CommunicationScope = {
    tenantId: identity.tenant_id,
    spaceId: identity.space_id,
    userId: identity.owner_user_id,
    role: "product_end_user",
    ...(identity.project_id ? { projectId: identity.project_id } : {}),
  };
  if (
    !(await scopeAccess(env, scope)) ||
    !(await channelPreferences(env, scope)).enabled.email
  ) {
    message.setReject("Assistant email is disabled or unavailable");
    return true;
  }
  if (message.rawSize > MAX_INBOUND_EMAIL_BYTES) {
    message.setReject("Message exceeds the inbox size limit");
    return true;
  }
  const parsed = await parseCloudflareEmail(message.raw);
  if (!(await scopeAccess(env, scope))) {
    message.setReject("Assistant workspace is unavailable");
    return true;
  }
  await env.PLATFORM_DB.prepare(
    "UPDATE assistant_communication_identities SET email_status='ready' WHERE id=? AND status='active'"
  )
    .bind(identity.id)
    .run();
  const externalId = parsed.messageId;
  // D12b.8.2: the receiving MTA prepends its own Authentication-Results. Cloudflare exposes
  // repeated headers combined with ", "; keep only the topmost header (the one this MTA added),
  // which starts with an authserv-id followed by ";". Ruling: DMARC pass is the only verified
  // sender signal; it is exposed to the bot but never raises the trust level. Cost if wrong: a
  // legitimate sender without DMARC is shown as unverified.
  const topAuthResults = (message.headers.get("authentication-results") ?? "")
    .split(/,\s*(?=[a-z0-9][a-z0-9.-]*\s*;)/i)[0] ?? "";
  const authVerdicts = parseAuthenticationResults(topAuthResults ? [{ key: "Authentication-Results", value: topAuthResults }] : [], { trustedAuthServId: CLOUDFLARE_AUTHSERV_ID });
  const verifiedSender = senderVerified(authVerdicts);
  // D12b.8.1: RFC 3834 loop guard. Auto-generated or system mail is stored but never wakes the bot.
  const autoReply = classifyAutoReply({
    headers: [...message.headers].map(([key, value]) => ({ key, value })),
    from: parsed.from,
  }).autoReply;
  if (
    await env.PLATFORM_DB.prepare(
      "SELECT id FROM assistant_communication_messages WHERE identity_id=? AND provider_message_id=?"
    )
      .bind(identity.id, externalId)
      .first()
  )
    return true;
  const count = await env.PLATFORM_DB.prepare(
    "SELECT COUNT(*) AS n FROM assistant_communication_messages WHERE identity_id=? AND created_at>=date('now') AND direction='inbound'"
  )
    .bind(identity.id)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= 1000) {
    message.setReject("Assistant inbox daily limit reached");
    return true;
  }
  const admitted = await env.PLATFORM_DB.prepare(
    "INSERT INTO assistant_mail_ingress_usage(tenant_id,space_id,day,bytes,messages) VALUES(?,?,date('now'),?,1) ON CONFLICT(tenant_id,space_id,day) DO UPDATE SET bytes=assistant_mail_ingress_usage.bytes+excluded.bytes,messages=assistant_mail_ingress_usage.messages+1 WHERE assistant_mail_ingress_usage.bytes+excluded.bytes<=20971520 AND assistant_mail_ingress_usage.messages<1000 RETURNING bytes"
  )
    .bind(identity.tenant_id, identity.space_id, message.rawSize)
    .first();
  if (!admitted) {
    message.setReject("Space inbox daily storage allowance reached");
    return true;
  }
  const id = "in-" + (await hashEmailAddress(identity.id + ":" + externalId));
  // A dedicated tagged address correlates verification to the pending browser task. Never
  // store an expired verification email as ordinary inbox text containing a reusable code.
  const verification = local.includes("+v-");
  if (verification) {
    const { receiveVerification } = await import("./verification.js");
    const handled = await receiveVerification(
      env,
      identity,
      recipient,
      parsed,
      id
    );
    if (!handled) {
      const registered = await env.PLATFORM_DB.prepare(
        "SELECT connection_id FROM assistant_website_mail_aliases WHERE identity_id=? AND address_hash=?"
      )
        .bind(identity.id, await hashEmailAddress(recipient))
        .first();
      if (!registered) {
        message.setReject("Unknown verification account");
        return true;
      }
    }
  }
  const token = /\[naelao:([a-f0-9]{64})\]/i.exec(parsed.subject)?.[1];
  const subject = verification
    ? "[Website verification]"
    : parsed.subject.replace(/\[naelao:[a-f0-9]{64}\]/gi, "[owner command]");
  const attachments = [] as Array<{
    id: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
  }>;
  if (!verification)
    for (const [index, file] of parsed.attachments.entries()) {
      const attachmentId = `${id}-a${index}`;
      await storeBody(env, identity, attachmentId, {
        data: btoa(
          Array.from(file.bytes, (byte) => String.fromCharCode(byte)).join("")
        ),
        filename: file.filename,
        mimeType: file.mimeType,
        sizeBytes: file.bytes.byteLength,
      });
      attachments.push({
        id: attachmentId,
        filename: file.filename,
        mimeType: file.mimeType,
        sizeBytes: file.bytes.byteLength,
      });
    }
  const privateOwner = verification
    ? await env.PLATFORM_DB.prepare(
        "SELECT actor_id FROM assistant_verification_waits WHERE identity_id=? AND address_hash=? ORDER BY created_at DESC LIMIT 1"
      )
        .bind(identity.id, await hashEmailAddress(recipient))
        .first<{ actor_id: string }>()
    : null;
  const key = await storeBody(env, identity, id, {
    text: verification
      ? "[Verification message delivered privately to its pending browser workflow]"
      : parsed.text.replace(/\[naelao:[a-f0-9]{64}\]/gi, "[owner command]"),
    attachments,
    ...(verification
      ? {
          private_text: parsed.text,
          private_subject: parsed.subject,
          private_actor_id: privateOwner?.actor_id ?? null,
        }
      : {}),
    untrusted: true,
    sender_authenticated: verifiedSender,
    auth_verdicts: authVerdicts,
  });
  const replyThread = /\+thread-([A-Za-z0-9._:-]{1,160})$/.exec(local)?.[1];
  const replyToken = /\+t-(\d{13}-[0-9a-f]{8})$/.exec(local)?.[1];
  const references = (message.headers.get("in-reply-to") ?? "").slice(0, 998);
  const prior = replyToken
    ? await env.PLATFORM_DB.prepare(
        "SELECT COALESCE(thread_id,id) AS thread FROM assistant_communication_messages WHERE identity_id=? AND substr(id,1,?)=? AND direction='outbound'"
      )
        .bind(identity.id, REPLY_TOKEN_LENGTH, replyToken)
        .first<{ thread: string }>()
    : replyThread
    ? await env.PLATFORM_DB.prepare(
        "SELECT COALESCE(thread_id,id) AS thread FROM assistant_communication_messages WHERE identity_id=? AND id=?"
      )
        .bind(identity.id, replyThread)
        .first<{ thread: string }>()
    : references
      ? await env.PLATFORM_DB.prepare(
          "SELECT COALESCE(thread_id,id) AS thread FROM assistant_communication_messages WHERE identity_id=? AND provider_message_id=?"
        )
          .bind(identity.id, references)
          .first<{ thread: string }>()
      : null;
  const inserted = await env.PLATFORM_DB.prepare(
    "INSERT OR IGNORE INTO assistant_communication_messages(id,identity_id,provider_message_id,direction,sender,recipient,subject,thread_id,status,body_key) VALUES(?,?,?,'inbound',?,?,?,?,'received',?)"
  )
    .bind(
      id,
      identity.id,
      externalId,
      parsed.from.toLowerCase(),
      recipient,
      subject,
      prior?.thread ?? id,
      key
    )
    .run();
  if (!inserted.meta.changes || verification) return true;
  // Mail with other people on it is a group: it runs no owner command and keeps a conversation of its own.
  const others = (parsed.addressed ?? []).filter((address) => address !== recipient && address !== parsed.from.toLowerCase()
    && address.split("+")[0]!.split("@")[0] + "@" + address.split("@")[1] !== base);
  let commandDispatched = false;
  const controller = await env.PLATFORM_DB.prepare(
    "SELECT user_id FROM assistant_communication_controllers WHERE identity_id=? AND channel='email' AND address=? AND status='active'"
  )
    .bind(identity.id, parsed.from.toLowerCase())
    .first<{ user_id: string }>();
  if (controller && !others.length) {
    const commandId = crypto.randomUUID();
    await env.PLATFORM_DB.prepare(
      "INSERT OR IGNORE INTO assistant_communication_commands(id,identity_id,message_id,controller_user_id) VALUES(?,?,?,?)"
    )
      .bind(commandId, identity.id, id, controller.user_id)
      .run();
    const policy = JSON.parse(identity.autonomy_json) as { mode: string };
    if (token && policy.mode === "standing") {
      const consumed = await env.PLATFORM_DB.prepare(
        "DELETE FROM assistant_command_tokens WHERE token_hash=? AND identity_id=? AND user_id=? AND expires_at>? RETURNING user_id"
      )
        .bind(
          await hashEmailAddress(token),
          identity.id,
          controller.user_id,
          new Date().toISOString()
        )
        .first();
      const controllerScope = { ...scope, userId: controller.user_id };
      if (consumed && (await scopeAccess(env, controllerScope, true))) {
        await dispatchCommunicationCommand(
          env,
          controllerScope,
          identity,
          commandId
        );
        commandDispatched = true;
      }
    }
  }
  // D12b.8.1: per-thread bot-reply budget for the last hour. Over budget, the message is kept in
  // the inbox but does not wake the bot, so a bot-to-bot exchange cannot loop.
  const threadBotReplies = await env.PLATFORM_DB.prepare(
    "SELECT COUNT(*) AS n FROM assistant_communication_messages WHERE identity_id=? AND thread_id=? AND direction='outbound' AND created_at>=datetime('now','-1 hour')"
  )
    .bind(identity.id, prior?.thread ?? id)
    .first<{ n: number }>();
  const lastDay = await env.PLATFORM_DB.prepare(
    "SELECT direction, created_at FROM assistant_communication_messages WHERE identity_id=? AND thread_id=? AND created_at>=datetime('now','-1 day') ORDER BY created_at DESC LIMIT 40"
  )
    .bind(identity.id, prior?.thread ?? id)
    .all<{ direction: string; created_at: string }>();
  const mayWake = !autoReply && botReplyAllowed(threadBotReplies?.n ?? 0)
    && !looksLikeMachineLoop((lastDay.results ?? []).reverse().map((row) => ({ direction: row.direction, at: Date.parse(`${row.created_at.replace(" ", "T")}Z`) })));
  // Approved owner commands already start their own run. Ordinary inbound email uses the same
  // durable wake queue as messaging channels and is scoped to the Space or project assistant.
  if (!commandDispatched && mayWake && env.CHANNEL_SESSIONS) {
    await tracedQueue(env.CHANNEL_SESSIONS).send({
      type: "inbound_channel",
      channel_type: "email",
      space_id: identity.space_id,
      tenant_id: identity.tenant_id,
      ...(identity.project_id ? { project_id: identity.project_id } : {}),
      request_id: crypto.randomUUID(),
      end_user_id: others.length ? `group:${prior?.thread ?? id}` : parsed.from.toLowerCase(),
      // D12b.8.3: the bot reads only the sender's new text; quoted history stays in R2 only.
      content: `Subject: ${subject}\n\n${stripQuotedText(parsed.text).replace(/\[naelao:[a-f0-9]{64}\]/gi, "[owner command]").slice(0, 8_000)}`,
      metadata: {
        provider: identity.email_provider,
        providerMessageId: externalId,
        emailMessageId: id,
        identityId: identity.id,
        projectId: identity.project_id,
        trustLevel: "unverified",
        senderVerified: verifiedSender,
        attachments: attachments.map(({ id: attachmentId, filename, mimeType, sizeBytes }) => ({ id: attachmentId, filename, mimeType, sizeBytes })),
      },
    });
  }
  return true;
}
