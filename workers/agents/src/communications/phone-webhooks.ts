import type { Hono } from "hono";
import { enqueueIngress, INGRESS_MARKER_HEADER, isIngressReplay } from "../channels/ingress-queue.js";
import { twilioInboundIdempotencyKey, withTwilioInboundIdempotency } from "./twilio-inbound-idempotency.js";
import { TwilioAdapter } from "@cloudflare/voice-twilio";
import { validateTwilioFormWebhook, validateTwilioMediaStream } from "../voice/twilio-telephony.js";
import { verifyOwnerVoiceTicket } from "../voice/voice-ticket.js";
import {
  claimLiveCall,
  liveCallAllowed,
  liveCallTicket,
  liveCodeHash,
  type LiveCall,
} from "./live-calls.js";
import { mintInternalToken, readBoundedResponseJson, readBoundedRequestText, signInternalRequest } from "@naelao/http";
import { isSpaceNetworkEgressDenied } from "@naelao/security";
import type { AgentsEnv } from "../index.js";
import {
  channelPreferences,
  scopeAccess,
  storeBody,
  type CommunicationIdentity,
  type CommunicationScope,
} from "./core.js";
import { type AssistantPhoneBinding, validatePhonePolicy } from "./phones.js";
import {
  phonePublicOrigin,
  phoneProvider,
  resolvePhoneCredentials,
  xml,
} from "./phone-provider.js";
import { traced } from "@naelao/tracing";
const response = (body: string, status = 200) =>
  new Response(
    `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`,
    {
      status,
      headers: {
        "content-type": "application/xml",
        "cache-control": "no-store",
      },
    }
  );
const reject = () => response("<Reject/>", 403);
const callId = /^CA[a-fA-F0-9]{32}$/;
const messageId = /^(?:SM|MM)[a-fA-F0-9]{32}$/;
async function liveStreamResponse(
  env: AgentsEnv,
  live: LiveCall
): Promise<Response> {
  const ticket = await liveCallTicket(env, live);
  const agentName =
    "phone-" +
    (await liveCodeHash(
      live.binding_id,
      JSON.stringify([live.tenant_id, live.user_id, live.session_id])
    ));
  const stream = new URL(
    `/assistant-phone/live-stream/${agentName}/${encodeURIComponent(ticket)}`,
    phonePublicOrigin(env)
  );
  stream.protocol = "wss:";
  return response(
    `<Connect><Stream url="${xml(stream.toString())}"/></Connect><Hangup/>`
  );
}
const caller = (s: string) => /^[+a-zA-Z0-9][+a-zA-Z0-9 ._-]{0,63}$/.test(s);
export function registerPhoneWebhooks(app: Hono<{ Bindings: AgentsEnv }>) {
  app.get("/assistant-phone/live-stream/:id/:ticket", async (c) => {
    const token = c.req.param("ticket"),
      id = c.req.param("id");
    const ticket = await verifyOwnerVoiceTicket(
      token,
      c.env.PLATFORM_SECRET,
      id
    );
    if (!ticket?.phoneBindingId || !ticket.callSid || new URL(c.req.url).search)
      return reject();
    const live = await c.env.PLATFORM_DB.prepare(
      "SELECT * FROM assistant_live_calls WHERE id=? AND binding_id=? AND call_sid=? AND tenant_id=? AND user_id=? AND status='connected' AND deadline>?"
    )
      .bind(
        ticket.nonce,
        ticket.phoneBindingId,
        ticket.callSid,
        ticket.tenantId,
        ticket.userId,
        Math.floor(Date.now() / 1000)
      )
      .first<LiveCall>();
    const binding = await c.env.PLATFORM_DB.prepare(
      "SELECT * FROM assistant_phone_bindings WHERE id=? AND status='active'"
    )
      .bind(ticket.phoneBindingId)
      .first<AssistantPhoneBinding>();
    const identity = binding
      ? await c.env.PLATFORM_DB.prepare(
          "SELECT * FROM assistant_communication_identities WHERE id=? AND status='active'"
        )
          .bind(binding.identity_id)
          .first<CommunicationIdentity>()
      : null;
    const credentials =
      identity && binding
        ? await resolvePhoneCredentials(c.env, identity, binding.payer, binding)
        : null;
    const canonical = new URL(c.req.url);
    canonical.protocol = "wss:";
    canonical.host = new URL(phonePublicOrigin(c.env)).host;
    if (
      !live ||
      !identity ||
      !credentials ||
      credentials.accountSid !== binding?.provider_account_sid ||
      !(await liveCallAllowed(c.env, live)) ||
      !validateTwilioMediaStream({
        authToken: credentials.authToken,
        signature: c.req.header("x-twilio-signature") ?? null,
        canonicalUrl: canonical.toString(),
      })
    )
      return reject();
    const internal = new URL(c.req.url);
    internal.searchParams.set("ticket", token);
    return TwilioAdapter.handleRequest(
      new Request(internal, c.req.raw),
      c.env as unknown as Record<string, unknown>,
      "OWNER_VOICE_AGENT",
      { instanceName: id }
    );
  });
  app.post("/assistant-phone/twilio/:bindingId/:event", async (c) => {
    const event = c.req.param("event");
    if (
      ![
        "sms",
        "answer",
        "menu",
        "live-code",
        "voicemail",
        "transcript",
        "status",
      ].includes(event)
    )
      return reject();
    const binding = await c.env.PLATFORM_DB.prepare(
      "SELECT * FROM assistant_phone_bindings WHERE id=?"
    )
      .bind(c.req.param("bindingId"))
      .first<AssistantPhoneBinding>();
    if (!binding) return reject();
    const identity = await c.env.PLATFORM_DB.prepare(
      "SELECT * FROM assistant_communication_identities WHERE id=? AND status='active'"
    )
      .bind(binding.identity_id)
      .first<CommunicationIdentity>();
    if (!identity) return reject();
    const credentials = await resolvePhoneCredentials(
      c.env,
      identity,
      binding.payer,
      binding
    );
    if (!credentials || credentials.accountSid !== binding.provider_account_sid)
      return reject();
    let raw: string;
    try {
      raw = await readBoundedRequestText(c.req.raw, 32768);
    } catch {
      return response("", 413);
    }
    const canonical = phonePublicOrigin(c.env) + new URL(c.req.url).pathname;
    if (
      new URL(c.req.url).search ||
      !validateTwilioFormWebhook({
        authToken: credentials.authToken,
        signature: c.req.header("x-twilio-signature") ?? null,
        canonicalUrl: canonical,
        rawBody: raw,
      })
    )
      return reject();
    const form = new URLSearchParams(raw);
    if (form.get("AccountSid") !== credentials.accountSid) return reject();
    // D12.M1.2: an SMS is acknowledged once stored and queued; the queue posts it back here, signature and all.
    let replay = false;
    if (event === "sms") {
      replay = await isIngressReplay(c.env.PLATFORM_SECRET, "sms", identity.space_id, raw, c.req.header(INGRESS_MARKER_HEADER));
      if (!replay && c.env.CHANNEL_INGRESS_QUEUE_ENABLED === "true"
        && await enqueueIngress(c.env, { channel: "sms", spaceId: identity.space_id, rawBody: raw,
          path: new URL(c.req.url).pathname, headers: Object.fromEntries(c.req.raw.headers) }))
        return response("");
    }
    // D20.8.4: the callback is authenticated and its tenant is known; only now may its provider
    // idempotency key take a lock. A replayed callback returns the cached TwiML without side effects.
    const idempotencyKey = await twilioInboundIdempotencyKey(
      binding.id,
      event,
      c.req.header("i-twilio-idempotency-token") ?? null,
      raw,
    );
    const handled = await withTwilioInboundIdempotency(c.env.PLATFORM_DB, identity.tenant_id, idempotencyKey, async () => {
      // Final statuses may arrive after disable. They may only update known scoped records.
      if (event === "status") {
        const sid = form.get("MessageSid") ?? form.get("CallSid") ?? "";
        if (!callId.test(sid) && !messageId.test(sid)) return reject();
        const status = form.get("MessageStatus") ?? form.get("CallStatus") ?? "";
        if (
          ![
            "delivered",
            "undelivered",
            "failed",
            "completed",
            "busy",
            "no-answer",
            "canceled",
            "read",
          ].includes(status)
        )
          return response("");
        if (callId.test(sid))
          await c.env.PLATFORM_DB.prepare(
            "UPDATE assistant_live_calls SET status='ended' WHERE binding_id=? AND call_sid=? AND status='connected'"
          )
            .bind(binding.id, sid)
            .run();
        if (callId.test(sid) && binding.purpose === "extension") {
          const durationRaw = form.get("CallDuration") ?? "";
          const duration = /^\d{1,5}$/.test(durationRaw) && Number(durationRaw) <= 86_400
            ? Number(durationRaw)
            : null;
          // Twilio's signed terminal callback may update only a call already admitted on this exact
          // line. Final states are monotonic; a duplicate is harmless and a conflicting late state
          // cannot rewrite the owner history.
          await c.env.PLATFORM_DB.prepare(`UPDATE assistant_phone_events
            SET status=?,duration_seconds=COALESCE(?,duration_seconds),updated_at=datetime('now')
            WHERE id=? AND binding_id=? AND kind='call'
              AND (status IN ('received','in-progress','answered') OR status=?)`)
            .bind(status, duration, sid, binding.id, status)
            .run();
        }
        const row = await c.env.PLATFORM_DB.prepare(
          "SELECT id FROM assistant_phone_actions WHERE binding_id=? AND provider_sid=?"
        )
          .bind(binding.id, sid)
          .first<{ id: string }>();
        if (!row) return response("");
        // Receipts are separate from approval/send state. A late status cannot reopen a sent action.
        await c.env.PLATFORM_DB.prepare(
          "INSERT INTO assistant_phone_events(id,binding_id,kind,sender,status,action_id,duration_seconds) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING"
        )
          .bind(
            `${sid}:${status}`,
            binding.id,
            "delivery",
            binding.phone_number ?? "",
            status,
            row.id,
            /^\d{1,6}$/.test(form.get("CallDuration") ?? "")
              ? Number(form.get("CallDuration"))
              : null
          )
          .run();
        return response("");
      }
      const scope: CommunicationScope = {
        tenantId: identity.tenant_id,
        spaceId: identity.space_id,
        userId: identity.owner_user_id,
        role: "product_end_user",
        ...(identity.project_id ? { projectId: identity.project_id } : {}),
      };
      // Internal voice admission authenticates the actual member using an app-issued code.
      // A Project identity's original creator is not the principal of later members' calls.
      const privateVoice =
        binding.purpose !== "extension" &&
        ["answer", "live-code"].includes(event);
      if (
        binding.status !== "active" ||
        (!privateVoice && !(await scopeAccess(c.env, scope, true))) ||
        (!privateVoice &&
          !(await channelPreferences(c.env, scope)).enabled.phone) ||
        (await isSpaceNetworkEgressDenied(c.env.PLATFORM_DB, identity.space_id))
      )
        return reject();
      const policy = validatePhonePolicy(JSON.parse(binding.policy_json));
      const from = form.get("From") ?? "",
        to = form.get("To") ?? "",
        sid = form.get(event === "sms" ? "MessageSid" : "CallSid") ?? "";
      // Recording/transcription callbacks have fewer fields. Their CallSid must match admitted ingress.
      if (event === "voicemail" || event === "transcript") {
        if (!callId.test(sid) || !policy.voicemail) return reject();
        const admitted = await c.env.PLATFORM_DB.prepare(
          "SELECT id FROM assistant_phone_events WHERE id=? AND binding_id=? AND kind='call'"
        )
          .bind(sid, binding.id)
          .first();
        if (!admitted) return reject();
        const recording = form.get("RecordingSid") ?? "";
        if (!/^RE[a-fA-F0-9]{32}$/.test(recording)) return reject();
        const id = `${sid}:${event}`,
          existing = await c.env.PLATFORM_DB.prepare(
            "SELECT id FROM assistant_phone_events WHERE id=?"
          )
            .bind(id)
            .first();
        if (existing) return response("");
        const text =
          event === "transcript"
            ? (form.get("TranscriptionText") ?? "").slice(0, 16000)
            : "";
        const key = await storeBody(c.env, identity, id, {
          text,
          recording_sid: recording,
          untrusted: true,
        });
        await c.env.PLATFORM_DB.prepare(
          "INSERT OR IGNORE INTO assistant_phone_events(id,binding_id,kind,sender,status,body_key) VALUES(?,?,?,?,?,?)"
        )
          .bind(id, binding.id, event, "", "received", key)
          .run();
        return response(
          "<Say>Thank you. Your message has been saved.</Say><Hangup/>"
        );
      }
      if (
        to !== binding.phone_number ||
        !caller(from) ||
        !(event === "sms" ? messageId : callId).test(sid)
      )
        return reject();
      const root = `${phonePublicOrigin(c.env)}/assistant-phone/twilio/${binding.id}`;
      if (event === "answer") {
        const resumed = await c.env.PLATFORM_DB.prepare(
          "SELECT l.* FROM assistant_live_calls l JOIN assistant_phone_events e ON e.id=l.call_sid AND e.binding_id=l.binding_id WHERE l.binding_id=? AND l.call_sid=? AND e.sender=? AND l.status='connected' AND l.deadline>?"
        )
          .bind(binding.id, sid, from, Math.floor(Date.now() / 1000))
          .first<LiveCall>();
        if (resumed)
          return (await liveCallAllowed(c.env, resumed))
            ? liveStreamResponse(c.env, resumed)
            : reject();
      }
      // A short-lived, app-authorized live session takes precedence only while armed.
      // Public caller IDs never become an owner credential.
      const armed =
        event === "answer"
          ? await c.env.PLATFORM_DB.prepare(
              "SELECT id FROM assistant_live_calls WHERE binding_id=? AND status='armed' AND expires_at>?"
            )
              .bind(binding.id, Math.floor(Date.now() / 1000))
              .first()
          : null;
      if (armed || event === "live-code") {
        const admitted = await c.env.PLATFORM_DB.prepare(
          "SELECT id FROM assistant_phone_events WHERE id=? AND binding_id=? AND sender=? AND kind='call'"
        )
          .bind(sid, binding.id, from)
          .first();
        if (!admitted && event === "live-code") return reject();
        if (!admitted) {
          const quota = await c.env.PLATFORM_DB.prepare(
            "INSERT INTO assistant_phone_ingress_usage(binding_id,day,calls) VALUES(?,date('now'),1) ON CONFLICT(binding_id,day) DO UPDATE SET calls=calls+1 WHERE calls<?"
          )
            .bind(binding.id, policy.maxDailyInboundCalls)
            .run();
          if (!quota.meta.changes) return reject();
          await c.env.PLATFORM_DB.prepare(
            "INSERT OR IGNORE INTO assistant_phone_events(id,binding_id,kind,sender,status) VALUES(?,?,'call',?,'received')"
          )
            .bind(sid, binding.id, from)
            .run();
        }
        if (event === "answer")
          return response(
            `<Gather input="dtmf" numDigits="8" timeout="15" action="${xml(root + "/live-code")}" method="POST"><Say>Enter the one-time call code shown in Naelao.</Say></Gather><Hangup/>`
          );
        const live = await claimLiveCall(
          c.env,
          binding,
          sid,
          form.get("Digits") ?? "",
          policy.maxCallSeconds
        );
        if (!live || !(await liveCallAllowed(c.env, live))) return reject();
        return liveStreamResponse(c.env, live);
      }
      // Internal lines never become public customer entry points, even when no code is armed.
      if (
        (event === "answer" || event === "menu") &&
        binding.purpose !== "extension"
      )
        return reject();
      const configuredHandler = await c.env.PLATFORM_DB.prepare(
        "SELECT binding_id,installation_id,handler_sha256,status FROM assistant_phone_extension_handlers WHERE binding_id=?"
      )
        .bind(binding.id)
        .first<{ binding_id: string; installation_id: string; handler_sha256: string; status: string }>();
      if ((event === "answer" || event === "menu") && (!configuredHandler
        || configuredHandler.status !== "active"
        || !/^[a-f0-9]{64}$/.test(configuredHandler.handler_sha256)))
        return reject();
      if (event === "answer" || event === "menu") {
        let admitted = await c.env.PLATFORM_DB.prepare(
          "SELECT id,sender,extension_installation_id,handler_sha256,settings_revision,settings_pinned FROM assistant_phone_events WHERE id=? AND binding_id=? AND sender=? AND kind='call'"
        )
          .bind(sid, binding.id, from)
          .first<{ id: string; sender: string; extension_installation_id: string | null; handler_sha256: string | null; settings_revision: number | null; settings_pinned: number }>();
        if (event === "menu" && !admitted) return reject();
        if (admitted && (admitted.extension_installation_id !== configuredHandler!.installation_id
          || admitted.handler_sha256 !== configuredHandler!.handler_sha256)) return reject();
        if (admitted && admitted.settings_pinned !== 1) return reject();
        if (event === "answer" && !admitted) {
          const quota = await c.env.PLATFORM_DB.prepare(
            "INSERT INTO assistant_phone_ingress_usage(binding_id,day,calls) VALUES(?,date('now'),1) ON CONFLICT(binding_id,day) DO UPDATE SET calls=calls+1 WHERE calls<?"
          )
            .bind(binding.id, policy.maxDailyInboundCalls)
            .run();
          if (!quota.meta.changes) return reject();
          let settingsRevision: number | null;
          try {
            const pinned = await traced(c.env.AGENTS_WORKER).fetch(await signInternalRequest(new Request("http://agents/internal/phone-extension-dispatch", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "x-naelao-tenant-id": identity.tenant_id,
                "x-naelao-internal-token": await mintInternalToken(c.env.PLATFORM_SECRET, identity.tenant_id),
              },
              body: JSON.stringify({ spaceId: identity.space_id, bindingId: binding.id, pinCall: true,
                expectedInstallationId: configuredHandler!.installation_id, expectedHandlerSha256: configuredHandler!.handler_sha256 }),
            }), c.env.PLATFORM_SECRET));
            const result = await readBoundedResponseJson<{ settings_revision?: unknown }>(pinned, 8_192);
            if (!pinned.ok || !(result.settings_revision === null
              || Number.isSafeInteger(result.settings_revision) && Number(result.settings_revision) >= 0)) return reject();
            settingsRevision = result.settings_revision as number | null;
          } catch { return reject(); }
          const inserted = await c.env.PLATFORM_DB.prepare(`INSERT OR IGNORE INTO assistant_phone_events(
            id,binding_id,kind,sender,status,extension_installation_id,handler_sha256,settings_revision,settings_pinned)
            SELECT ?,?,'call',?,'received',h.installation_id,h.handler_sha256,?,1
            FROM assistant_phone_extension_handlers h
            WHERE h.binding_id=? AND h.status='active' AND h.installation_id=? AND h.handler_sha256=?`)
            .bind(sid, binding.id, from, settingsRevision, binding.id, configuredHandler!.installation_id, configuredHandler!.handler_sha256)
            .run();
          const admittedCall = inserted.meta.changes ? null : await c.env.PLATFORM_DB.prepare(
            "SELECT id,sender,extension_installation_id,handler_sha256,settings_revision,settings_pinned FROM assistant_phone_events WHERE id=? AND binding_id=? AND kind='call'"
          ).bind(sid, binding.id).first<{ id: string; sender: string; extension_installation_id: string | null; handler_sha256: string | null; settings_revision: number | null; settings_pinned: number }>();
          admitted = inserted.meta.changes ? { id: sid, sender: from, extension_installation_id: configuredHandler!.installation_id,
            handler_sha256: configuredHandler!.handler_sha256, settings_revision: settingsRevision, settings_pinned: 1 } : admittedCall;
          if (!admitted || admitted.sender !== from || admitted.extension_installation_id !== configuredHandler!.installation_id
            || admitted.handler_sha256 !== configuredHandler!.handler_sha256 || admitted.settings_pinned !== 1) return reject();
        }
        const digits = form.get("Digits") ?? "";
        const speech = form.get("SpeechResult") ?? "";
        const confidenceRaw = form.get("Confidence");
        const confidence = confidenceRaw !== null && Number.isFinite(Number(confidenceRaw))
          ? Math.max(0, Math.min(1, Number(confidenceRaw))) : undefined;
        if (event === "menu" && !( /^[0-9]{1,8}$/.test(digits) || speech.length > 0)) return reject();
        if (new TextEncoder().encode(speech).byteLength > 2_000) return reject();
        const voiceEvent = event === "answer" ? "call.received" : speech ? "call.speech" : "call.digits";
        const callbackToken = c.req.header("i-twilio-idempotency-token") ?? form.get("SequenceNumber") ?? `${digits}:${speech}`;
        const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(callbackToken));
        const eventHash = Array.from(new Uint8Array(digest).slice(0, 12), byte => byte.toString(16).padStart(2, "0")).join("");
        const dispatched = await traced(c.env.AGENTS_WORKER).fetch(
          await signInternalRequest(new Request("http://agents/internal/phone-extension-dispatch", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-naelao-tenant-id": identity.tenant_id,
              "x-naelao-internal-token": await mintInternalToken(
                c.env.PLATFORM_SECRET,
                identity.tenant_id
              ),
            },
            body: JSON.stringify({
              spaceId: identity.space_id,
              bindingId: binding.id,
              expectedInstallationId: admitted?.extension_installation_id ?? configuredHandler!.installation_id,
              expectedHandlerSha256: admitted?.handler_sha256 ?? configuredHandler!.handler_sha256,
              ...(admitted ? { settingsRevision: admitted.settings_revision } : {}),
              event: {
                id: event === "answer" ? sid : `${sid}:${speech ? "speech" : "digits"}:${eventHash}`,
                type: voiceEvent,
                payload: { voice_event: voiceEvent, provider: "twilio", caller: from, ...(digits ? { digits } : {}), ...(speech ? { speech } : {}), ...(confidence !== undefined ? { confidence } : {}) },
              },
            }),
          }), c.env.PLATFORM_SECRET)
        );
        if (!dispatched.ok) return reject();
        try {
          const result = await readBoundedResponseJson<{ response: unknown }>(
            dispatched,
            8192
          );
          // D13.8.8: disclosure on answer; consent policy decides whether speech input is rendered.
          return response(
            (await import("./voice-response.js")).renderCustomerVoiceResponse(
              result.response,
              root + "/menu",
              { event: event === "answer" ? "answer" : "menu", policy: { aiDisclosure: policy.aiDisclosure !== false, allowSpeechInput: policy.allowSpeechInput === true } },
            )
          );
        } catch {
          return reject();
        }
      }
      const existing = await c.env.PLATFORM_DB.prepare(
        "SELECT id,status FROM assistant_phone_events WHERE id=? AND binding_id=?"
      )
        .bind(sid, binding.id)
        .first<{ id: string; status: string }>();
      const retryingExtensionDispatch = binding.purpose === "extension" && existing?.status === "received";
      if (existing && !retryingExtensionDispatch) return response("");
      const daily = event === "sms" ? "messages" : "calls",
        limit =
          event === "sms"
            ? policy.maxDailyInboundMessages
            : policy.maxDailyInboundCalls;
      if (!retryingExtensionDispatch) {
        const admitted = await c.env.PLATFORM_DB.prepare(
          `INSERT INTO assistant_phone_ingress_usage(binding_id,day,${daily}) VALUES(?,date('now'),1) ON CONFLICT(binding_id,day) DO UPDATE SET ${daily}=${daily}+1 WHERE ${daily}<?`
        )
          .bind(binding.id, limit)
          .run();
        // A queued SMS over the daily limit is dropped, not tried again.
        if (!admitted.meta.changes) return replay ? response("") : response('<Reject reason="busy"/>', 429);
      }
      const count = Number(form.get("NumMedia") ?? "0");
      if (!Number.isSafeInteger(count) || count < 0 || count > 10)
        return response("", 400);
      // URLs stay server side. Retrieval is restricted to this account + message + media resource.
      const media: Array<{ sid: string; content_type: string }> = [];
      for (let i = 0; i < count; i++) {
        const url = new URL(form.get(`MediaUrl${i}`) ?? "https://invalid");
        const match = url.pathname.match(
          new RegExp(
            `^/2010-04-01/Accounts/${credentials.accountSid}/Messages/${sid}/Media/(ME[a-fA-F0-9]{32})$`
          )
        );
        if (
          url.origin !== "https://api.twilio.com" ||
          url.search ||
          url.hash ||
          url.username ||
          url.password ||
          !match
        )
          return response("", 400);
        media.push({
          sid: match[1]!,
          content_type: (
            form.get(`MediaContentType${i}`) ?? "application/octet-stream"
          ).slice(0, 120),
        });
      }
      const incomingText = (form.get("Body") ?? "").slice(0, 16000);
      const verification = policy.allowWebsiteVerification
        ? await (await import("./verification.js")).receiveSmsVerification(
            c.env,
            identity,
            binding.id,
            from,
            incomingText,
            sid
          )
        : null;
      const privateCode =
        verification !== null ||
        (/\b(?:code|pin|passcode|otp|verification)\b/i.test(incomingText) &&
          /(?<!\d)\d{4,8}(?!\d)/.test(incomingText));
      let bodyKey: string | undefined;
      if (!retryingExtensionDispatch) {
        bodyKey = await storeBody(c.env, identity, sid, {
          text: privateCode
            ? "[private account verification message]"
            : incomingText,
          ...(privateCode
            ? {
                private_text: incomingText,
                private_actor_id: verification?.actorId ?? identity.owner_user_id,
              }
            : {}),
          media,
          untrusted: true,
        });
        await c.env.PLATFORM_DB.prepare(
          "INSERT OR IGNORE INTO assistant_phone_events(id,binding_id,kind,sender,status,body_key) VALUES(?,?,'sms',?,'received',?)"
        )
          .bind(sid, binding.id, from, bodyKey)
          .run();
      }
      if (binding.purpose === "extension") {
        const dispatched = await traced(c.env.AGENTS_WORKER).fetch(await signInternalRequest(new Request("http://agents/internal/phone-extension-dispatch", {
          method: "POST", headers: {
            "content-type": "application/json", "x-naelao-tenant-id": identity.tenant_id,
            "x-naelao-internal-token": await mintInternalToken(c.env.PLATFORM_SECRET, identity.tenant_id),
          },
          body: JSON.stringify({ spaceId: identity.space_id, bindingId: binding.id,
            event: { id: sid, type: "message.received", payload: { caller: from, text: incomingText, media } } }),
        }), c.env.PLATFORM_SECRET));
        if (!dispatched.ok) {
          // The event stays "received", so the queue's next try dispatches it again.
          if (replay && (dispatched.status >= 500 || dispatched.status === 429)) return response("", 503);
          await c.env.PLATFORM_DB.prepare("UPDATE assistant_phone_events SET status='extension_failed' WHERE id=? AND binding_id=?").bind(sid, binding.id).run();
          return response("");
        }
        const result = await readBoundedResponseJson<{ message?: unknown }>(dispatched, 8_192).catch((): { message?: unknown } => ({}));
        const reply = typeof result.message === "string" ? result.message.trim().slice(0, 1_600) : "";
        if (!reply) {
          await c.env.PLATFORM_DB.prepare("UPDATE assistant_phone_events SET status='extension_no_reply' WHERE id=? AND binding_id=?").bind(sid, binding.id).run();
          return response("");
        }
        // Claim before calling Twilio. If the provider response is lost, the event remains
        // indeterminate and is never automatically sent twice.
        const claimed = await c.env.PLATFORM_DB.prepare("UPDATE assistant_phone_events SET status='reply_sending' WHERE id=? AND binding_id=? AND status='received'").bind(sid, binding.id).run();
        if (!claimed.meta.changes) return response("");
        try {
          const sent = await phoneProvider(credentials, "Messages.json", "POST", new URLSearchParams({ From: binding.phone_number!, To: from, Body: reply }));
          const providerSid = String(sent.sid ?? "");
          if (!/^SM[a-fA-F0-9]{32}$/.test(providerSid)) throw new Error("extension_sms_receipt_unknown");
          await c.env.PLATFORM_DB.prepare("UPDATE assistant_phone_events SET status='reply_sent',action_id=? WHERE id=? AND binding_id=? AND status='reply_sending'").bind(providerSid, sid, binding.id).run();
        } catch {
          await c.env.PLATFORM_DB.prepare("UPDATE assistant_phone_events SET status='reply_indeterminate' WHERE id=? AND binding_id=? AND status='reply_sending'").bind(sid, binding.id).run();
        }
        return response("");
      }
      // Caller ID is not authentication. Even a paired number only creates a pending task.
      const controller = await c.env.PLATFORM_DB.prepare(
        "SELECT user_id FROM assistant_communication_controllers WHERE identity_id=? AND channel='phone' AND address=? AND status='active'"
      )
        .bind(identity.id, from)
        .first<{ user_id: string }>();
      if (controller && !privateCode) {
        await c.env.PLATFORM_DB.prepare(
          "INSERT OR IGNORE INTO assistant_communication_messages(id,identity_id,provider_message_id,direction,channel,sender,recipient,status,body_key) VALUES(?,?,?,'inbound','sms',?,?,'received',?)"
        )
          .bind(sid, identity.id, sid, from, to, bodyKey)
          .run();
        await c.env.PLATFORM_DB.prepare(
          "INSERT OR IGNORE INTO assistant_communication_commands(id,identity_id,message_id,controller_user_id) VALUES(?,?,?,?)"
        )
          .bind("cmd_" + sid, identity.id, sid, controller.user_id)
          .run();
      }
      return response("");

    });
    // Another delivery of the same SMS holds the key. Keep the stored copy in case that one fails.
    return replay && handled.status === 409 ? response("", 503) : handled;
  });
}
