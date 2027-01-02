import { DurableObject } from "cloudflare:workers";
import { ownKeyAllowed, spaceRequiresOwnKey } from "../../shared/own-key.js";
import { holdPlanSlot } from "../../plan-run-slot.js";
import { errorLabel, mintInternalToken, readBoundedResponseJson, signInternalRequest, upgradeInternalRequest } from "@naelao/http";
import { isSpaceNetworkEgressDenied } from "@naelao/security";
import { approvedAssistantVoice, type AssistantVoiceSettings } from "@naelao/agent-sdk";
import { currentTraceId, generateSpanId, traced, traceClass } from "@naelao/tracing";
import type { AgentsEnv } from "../../index.js";
import { createVaultProxy, credentialToken } from "../../script-engine/vault-proxy.js";
import { auditModeEnabled } from "../../shared/audit-gate.js";
import { createVoiceAudioAdmission } from "../audio-usage-admission.js";
import { createOpenRouterAudio } from "../openrouter-audio.js";
import { withPlatformAudioKey } from "../platform-audio-key.js";
import { verifyVoiceSession } from "../session-scope.js";
import { verifyOwnerVoiceTicket, type OwnerVoiceTicket } from "../voice-ticket.js";
import { REALTIME_MODEL, RealtimeCall, type CallSetup, type Job } from "./call.js";
import { chatJobs } from "./jobs.js";
import { whyRefused } from "./refusal.js";
import { wavPieces } from "./transcribe.js";

/** Money held ahead of spending; settled and renewed once most of it is used. */
const SEGMENT_USD = 0.1;
const SEGMENT_SPEND_USD = 0.06;
/** The provider ends a session at 30 minutes. */
const MAX_CALL_MINUTES = 29;
const RETURN_WINDOW_MS = 30_000;

type Active = {
  ticket: OwnerVoiceTicket; call: RealtimeCall; setup: CallSetup; upstream: WebSocket | null; browser: WebSocket | null;
  deadline: number; droppedAt?: number; reopened: boolean; finish: () => Promise<void>;
};

/** Asks the credentials worker for the Space's own key. It takes only W3C-shaped trace and span ids. */
export const realtimeKeyToken = (secret: string, ticket: OwnerVoiceTicket) =>
  credentialToken(secret, ticket.tenantId, ticket.spaceId, ticket.agentName, ticket.projectId,
    { actorId: ticket.userId, runId: `voice-${ticket.nonce}`, traceId: currentTraceId(), spanId: generateSpanId() }, "assistant-audio");

/** Relays the app's microphone to the realtime model and runs its tools. The key never reaches the app. */
export class RealtimeVoiceCall extends DurableObject<AgentsEnv> {
  private active: Active | null = null;
  private opening = false;
  /** The provider's reason for the last refusal. Filled on staging only. */
  private refused: Record<string, string> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
    const ticket = await verifyOwnerVoiceTicket(new URL(request.url).searchParams.get("ticket") ?? "", this.env.PLATFORM_SECRET, this.ctx.id.name ?? "");
    if (!ticket || !(await this.allowed(ticket))) return new Response("Voice authorization expired or invalid", { status: 401 });
    const pair = new WebSocketPair();
    const [browser, server] = [pair[0], pair[1]];
    server.accept();
    this.ctx.waitUntil(this.attach(ticket, server).catch(async (error: unknown) => {
      const code = error instanceof Error && /^voice_[a-z0-9_]{1,80}$/.test(error.message) ? error.message : "voice_call_failed";
      console.warn(JSON.stringify({ event: "realtime_voice_failed", code }));
      try { server.send(JSON.stringify({ type: "ended", reason: code, ...(this.refused ? { detail: this.refused } : {}) })); server.close(1011, code); } catch { /* already closed */ }
      await this.stop("failed");
    }));
    return new Response(null, { status: 101, webSocket: browser });
  }

  /** Gives back this call's place in the account's calls at once. */
  private releaseLine?: () => Promise<void>;

  private async attach(ticket: OwnerVoiceTicket, server: WebSocket): Promise<void> {
    server.addEventListener("close", () => this.dropped(server));
    server.addEventListener("error", () => this.dropped(server));
    server.addEventListener("message", (event) => this.fromApp(server, event.data));
    const current = this.active;
    if (current && current.call.state === "live") {
      // The same owner, chat and Project (the object's name): the app came back, or opened a second tab.
      const old = current.browser;
      current.browser = server; delete current.droppedAt; current.ticket = ticket;
      try { old?.close(1000, "voice_call_moved"); } catch { /* gone */ }
      server.send(JSON.stringify({ type: "ready" }));
      return;
    }
    if (this.opening) throw new Error("voice_call_already_starting");
    this.opening = true;
    try { await this.open(ticket, server); }
    finally { this.opening = false; }
  }

  private async open(ticket: OwnerVoiceTicket, server: WebSocket): Promise<void> {
    if (!this.env.BILLING_WORKER) throw new Error("voice_billing_unavailable");
    if (auditModeEnabled(this.env as { AUDIT_SPEND_ENABLED?: string })) throw new Error("voice_realtime_unavailable_in_audit_mode");
    const preferences = await this.preferences(ticket);
    if (!preferences) throw new Error("voice_disabled_or_unavailable");
    // No speech-to-speech model is known to handle Shona: the app falls back to speech to text.
    if (/^sn(-|$)/i.test(preferences.language)) throw new Error("voice_language_unsupported");
    // D10.M11.9: the plan's calls at once. A busy line is said at once, never queued.
    const slot = await holdPlanSlot(this.env, ticket.tenantId, ticket.spaceId, "calls", { waitMs: 0 });
    if (slot && "refused" in slot) throw new Error("voice_line_busy");
    if (slot) this.releaseLine = slot.release;
    const callId = ticket.nonce;
    const admission = createVoiceAudioAdmission({
      tenantId: ticket.tenantId, spaceId: ticket.spaceId, callId, secret: this.env.PLATFORM_SECRET, billingWorker: this.env.BILLING_WORKER,
      journal: this.ctx.storage, maxCostUsd: preferences.maxCallCostUsd,
      stillAllowed: () => this.allowed(ticket),
    });
    let segment = 0, spent = 0, tokens = 0;
    const hold = () => admission.authorize({
      model: REALTIME_MODEL, operation: "speech", inputBytes: 0, estimatedTokens: 30_000,
      estimatedCostUsd: Math.min(SEGMENT_USD, preferences.maxCallCostUsd), requestId: `rt-${callId}-${segment += 1}`,
    });
    let reservation: Awaited<ReturnType<typeof hold>> | null = await hold();
    const settle = async () => {
      const held = reservation;
      reservation = null;
      if (!held) return;
      try { await held.settle(spent, undefined, tokens); } catch { await held.pending(); }
      spent = 0; tokens = 0;
    };

    const profile = approvedAssistantVoice(null, preferences.modelClass)!;
    const runId = `voice-${callId}`;
    const audio = createOpenRouterAudio({
      vault: withPlatformAudioKey(createVaultProxy({
        credentialsWorker: this.env.CREDENTIALS_WORKER!, platformSecret: this.env.PLATFORM_SECRET, tenantId: ticket.tenantId, spaceId: ticket.spaceId,
        agentId: ticket.agentName, userId: ticket.userId, ...(ticket.projectId ? { projectId: ticket.projectId } : {}), runId, purpose: "assistant-audio",
      }), this.env, { tenantId: ticket.tenantId, spaceId: ticket.spaceId, runId }),
      credentialName: "llm_byok_active::openrouter", authorize: admission.authorize,
    });

    const storage = this.ctx.storage;
    const headers = await this.headers(ticket);
    const session = `http://spaces/spaces/${encodeURIComponent(ticket.spaceId)}/sessions/${encodeURIComponent(ticket.sessionId)}/messages`;
    const toApp = (event: Record<string, unknown>) => {
      try { this.active?.browser?.send(JSON.stringify(event)); } catch { /* the app is away */ }
      if (event["type"] === "ended") this.ctx.waitUntil(this.stop(String(event["reason"])));
    };
    const call = new RealtimeCall({
      callId,
      upstream: (event) => { try { this.active?.upstream?.send(JSON.stringify(event)); } catch { /* reopened by the close handler */ } },
      client: toApp,
      jobs: chatJobs(ticket, this.env.AGENTS_WORKER, this.env.PLATFORM_SECRET),
      store: { load: async () => await storage.get<Job[]>("realtime:jobs") ?? [], save: async (jobs) => { await storage.put("realtime:jobs", jobs); } },
      // A lost history line must not end the call.
      saveLine: async (role, text, key) => {
        const saved = await traced(this.env.SPACES_WORKER).fetch(await upgradeInternalRequest(new Request(session, {
          method: "POST",
          // Assistant lines are only accepted from a call with no user identity.
          headers: role === "user" ? headers : { "content-type": "application/json", "x-naelao-tenant-id": ticket.tenantId, "x-naelao-internal-token": headers["x-naelao-internal-token"] },
          // The owner's own message may not carry metadata: the chat refuses the whole line.
          body: JSON.stringify({ role, content: text.slice(0, 4000), client_message_id: `voice:${key}`, ...(role === "user" ? {} : { metadata: { voice_call: callId } }) }),
          signal: AbortSignal.timeout(10_000),
        }), this.env.PLATFORM_SECRET)).catch(() => null);
        if (!saved?.ok) console.warn(JSON.stringify({ event: "realtime_voice_line_not_saved", status: saved?.status ?? 0 }));
      },
      spend: async (costUsd, used) => {
        spent += costUsd; tokens += used;
        if (spent < SEGMENT_SPEND_USD) return true;
        await settle();
        try { reservation = await hold(); return true; } catch { return false; }
      },
      // The owner's words, by the same speech to text as the basic call, on the same key and cost limit.
      transcribe: async (chunks) => {
        let text = "";
        for (const data of wavPieces(chunks)) text += ` ${await audio.transcribe({
          model: profile.transcriptionModel, requestId: crypto.randomUUID(), data, format: "wav", priceUsdPerSecond: profile.transcriptionUsdPerSecond,
          ...(preferences.language !== "auto" ? { language: preferences.language } : {}),
        })}`;
        return text.trim();
      },
      now: Date.now,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
    const setup: CallSetup = {
      botName: "the owner's assistant", language: preferences.language, voice: "marin",
      history: await this.history(session, headers),
    };
    const minutes = Math.min(preferences.maxCallMinutes, MAX_CALL_MINUTES);
    this.active = { ticket, call, setup, upstream: null, browser: server, deadline: Date.now() + minutes * 60_000, reopened: false, finish: settle };
    await this.dialIn(this.active);
    await storage.setAlarm(this.active.deadline + RETURN_WINDOW_MS);
    this.timer = setInterval(() => this.ctx.waitUntil(this.tick()), 2_000);
  }

  private async dialIn(active: Active): Promise<void> {
    const upstream = await this.dial(active.ticket);
    upstream.accept();
    active.upstream = upstream;
    upstream.addEventListener("message", (event) => {
      if (typeof event.data !== "string") return;
      let parsed: unknown;
      try { parsed = JSON.parse(event.data); } catch { return; }
      this.ctx.waitUntil(active.call.provider(parsed).catch((error: unknown) => console.warn(JSON.stringify({ event: "realtime_voice_event_failed", error: errorLabel(error) }))));
    });
    const lost = () => {
      if (this.active !== active || active.upstream !== upstream || active.call.state !== "live") return;
      active.upstream = null;
      // One fresh session; jobs live in Naelao, not in the provider session.
      if (active.reopened) { this.ctx.waitUntil(active.call.end("provider_lost")); return; }
      active.reopened = true;
      this.ctx.waitUntil(this.dialIn(active).catch(() => active.call.end("provider_lost")));
    };
    upstream.addEventListener("close", lost);
    upstream.addEventListener("error", lost);
    await active.call.start(active.setup);
  }

  /** The Space's own key stays in the credentials worker; without one Naelao's key is used, as for other audio. */
  private async dial(ticket: OwnerVoiceTicket): Promise<WebSocket> {
    this.refused = undefined;
    const upgrade = { upgrade: "websocket" };
    let response: Response | null = null;
    let platformKey: string | undefined;
    if (this.env.CREDENTIALS_WORKER && await ownKeyAllowed(this.env.PLATFORM_DB, ticket.tenantId, ticket.spaceId)) {
      const token = await realtimeKeyToken(this.env.PLATFORM_SECRET, ticket);
      response = await traced(this.env.CREDENTIALS_WORKER).fetch(new Request(
        `http://credentials/v1/internal/spaces/${encodeURIComponent(ticket.spaceId)}/realtime`,
        { headers: { ...upgrade, "x-naelao-tenant-id": ticket.tenantId, "x-naelao-credential-token": token } }));
    }
    if (!response || response.status === 404) {
      if (await spaceRequiresOwnKey(this.env.PLATFORM_DB, ticket.tenantId, ticket.spaceId)) throw new Error("own_openrouter_key_missing");
      if (!this.env.OPENROUTER_API_KEY) throw new Error("voice_key_unavailable");
      if (await isSpaceNetworkEgressDenied(this.env.PLATFORM_DB, ticket.spaceId)) throw new Error("voice_egress_denied");
      platformKey = this.env.OPENROUTER_API_KEY;
      response = await fetch("https://openrouter.ai/api/alpha/realtime?model=openai%2Fgpt-realtime-2.1-mini", { headers: { ...upgrade, authorization: `Bearer ${this.env.OPENROUTER_API_KEY}` } });
    }
    if (!response.webSocket) {
      console.warn(JSON.stringify({ event: "realtime_voice_refused", status: response.status }));
      if (this.env.ENVIRONMENT === "staging") this.refused = await whyRefused(response, platformKey);
      throw new Error(`voice_provider_refused_${response.status}`);
    }
    return response.webSocket;
  }

  private fromApp(socket: WebSocket, data: unknown): void {
    const active = this.active;
    if (!active || active.browser !== socket || typeof data !== "string" || data.length > 256_000) return;
    let message: { type?: string; data?: unknown; item_id?: unknown; ms?: unknown; text?: unknown };
    try { message = JSON.parse(data); } catch { return; }
    if (message.type === "audio" && typeof message.data === "string") active.call.audio(message.data);
    else if (message.type === "played" && typeof message.item_id === "string" && typeof message.ms === "number") this.ctx.waitUntil(active.call.played(message.item_id, message.ms));
    else if (message.type === "typed" && typeof message.text === "string") active.call.typed(message.text);
    else if (message.type === "end") this.ctx.waitUntil(active.call.hangup());
  }

  private dropped(socket: WebSocket): void {
    if (this.active?.browser !== socket) return;
    this.active.browser = null;
    this.active.droppedAt = Date.now();
  }

  private async tick(): Promise<void> {
    const active = this.active;
    if (!active) return;
    if (active.droppedAt && Date.now() - active.droppedAt >= RETURN_WINDOW_MS) return active.call.end("connection_lost");
    if (Date.now() >= active.deadline) return active.call.end("time_limit");
    await active.call.tick();
  }

  /** Jobs carry on without the call: each is its own background run. */
  private async stop(reason: string): Promise<void> {
    const active = this.active;
    this.active = null;
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    const release = this.releaseLine;
    delete this.releaseLine;
    await release?.();
    if (!active) return;
    try { active.upstream?.close(1000, "voice_call_ended"); } catch { /* gone */ }
    try { active.browser?.close(1000, reason.slice(0, 100)); } catch { /* gone */ }
    await active.finish().catch(() => undefined);
  }

  override async alarm(): Promise<void> {
    if (this.active) await this.active.call.end("time_limit");
  }

  private async headers(ticket: OwnerVoiceTicket) {
    return {
      "content-type": "application/json", "x-naelao-tenant-id": ticket.tenantId, "x-naelao-user-id": ticket.userId,
      "x-naelao-role": ticket.callerRole, "x-naelao-internal-token": await mintInternalToken(this.env.PLATFORM_SECRET, ticket.tenantId),
    };
  }

  private async history(url: string, headers: Record<string, string>): Promise<string> {
    const response = await traced(this.env.SPACES_WORKER).fetch(await upgradeInternalRequest(new Request(`${url}?limit=12`, { headers }), this.env.PLATFORM_SECRET)).catch(() => null);
    if (!response?.ok) return "";
    const body = await readBoundedResponseJson<{ data?: Array<{ role?: string; content?: string }> }>(response, 512 * 1024).catch(() => null);
    const messages = body?.data ?? [];
    return messages.slice(-12).map((message) => `${message.role === "user" ? "Owner" : "You"}: ${String(message.content ?? "").slice(0, 300)}`).join("\n").slice(-3000);
  }

  private async allowed(ticket: OwnerVoiceTicket): Promise<boolean> {
    try {
      await verifyVoiceSession(this.env.SPACES_WORKER, this.env.PLATFORM_SECRET,
        { tenantId: ticket.tenantId, spaceId: ticket.spaceId, userId: ticket.userId, role: ticket.callerRole, ...(ticket.projectId ? { projectId: ticket.projectId } : {}) }, ticket.sessionId);
    } catch { return false; }
    return !(await isSpaceNetworkEgressDenied(this.env.PLATFORM_DB, ticket.spaceId));
  }

  private async preferences(ticket: OwnerVoiceTicket) {
    const query = new URLSearchParams(ticket.projectId ? { project_id: ticket.projectId } : {});
    const response = await traced(this.env.SPACES_WORKER).fetch(await signInternalRequest(new Request(
      `http://spaces/spaces/${encodeURIComponent(ticket.spaceId)}/assistant-voice${query.size ? `?${query}` : ""}`,
      { headers: await this.headers(ticket) }), this.env.PLATFORM_SECRET));
    if (!response.ok) return null;
    const preferences = (await readBoundedResponseJson<AssistantVoiceSettings>(response, 64 * 1024)).preferences;
    return preferences?.enabled ? preferences : null;
  }
}

traceClass(RealtimeVoiceCall);
