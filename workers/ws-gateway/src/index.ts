// WebSocket Gateway via Durable Object — one WsHubDO per Space, manages live WS connections
// Dashboard clients connect to receive live session/agent events.
import { verifyWsTicket } from "./ws-ticket.js";
import { DurableObject } from "cloudflare:workers";
import { mintInternalToken, readBoundedRequestBytes, RequestBodyTooLargeError, verifyInternalTokenV2, takeNonce, signInternalRequest, upgradeInternalRequest } from "@naelao/http";
import { restoreWsSessionMeta, type WsSessionMeta } from "./session-meta";
import { blocksNodeEdit } from "./node-lease-gate";
import { parseBroadcastAudience, socketMayReceive } from "./audience";
import { SpaceEventLog } from "./event-log";
import { traced, traceClass, traceHandlers } from "../../../packages/tracing/src/index.js";

interface Env {
  ENVIRONMENT: string;
  PLATFORM_SECRET: string;
  WS_HUB: DurableObjectNamespace<WsHubDO>;
  PLATFORM_APEX?: string; // default "naelao.com"; any https subdomain of it is an allowed origin
  ALLOWED_ORIGINS?: string; // comma-separated list, e.g. "https://app.naelao.com,https://dash.naelao.com"
  AGENTS_WORKER?: Fetcher;
}

// G-AL03: Strict origin validation to prevent subdomain spoofing.
// Uses URL parsing and exact hostname matching — not string.includes() or endsWith().
function isAllowedOrigin(origin: string | null, env: Env): boolean {
  if (!origin) return false;

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return false;
  }

  // In development, allow localhost
  if (env.ENVIRONMENT === "development" || env.ENVIRONMENT === "dev") {
    if (parsedOrigin.hostname === "localhost" || parsedOrigin.hostname === "127.0.0.1") {
      return true;
    }
  }

  // Check explicit allowlist if provided
  if (env.ALLOWED_ORIGINS) {
    const allowed = env.ALLOWED_ORIGINS.split(",").map((o) => o.trim());
    if (allowed.includes(origin)) return true;
  }

  // Default: allow any subdomain of the platform apex (exact suffix, not substring match)
  const apex = (env.PLATFORM_APEX ?? "naelao.com").trim().toLowerCase();
  const hostname = parsedOrigin.hostname;
  return hostname === apex || hostname.endsWith(`.${apex}`);
}

interface PresenceState extends Record<string, SqlStorageValue> { user_id: string; file_path: string | null; cursor_line: number | null; cursor_col: number | null; last_seen: number }

const PRESENCE_INTERVAL_MS = 1_000;

interface BroadcastBody {
  spaceId?: string;
  event: string;
  data: unknown;
  audience?: unknown;
}

interface UiActionEvent {
  type: "mcp.ui_action";
  action?: unknown;
  payload?: unknown;
  projectId?: unknown;
  requestId?: unknown;
}

function actionIsDocumentMutation(action: unknown): boolean {
  return action === "redline.accept_clause" || action === "redline.apply_patch";
}

// WsHubDO — one DO per Space (D20.M3.4). Manages that Space's WebSocket connections.
// Uses Hibernation API (ctx.acceptWebSocket) so the DO can hibernate between events
// and connections are preserved across hibernation cycles.
export class WsHubDO extends DurableObject<Env> {
  // In-memory session map — only valid while the DO is active (not hibernated).
  // DO hibernation kills in-memory state; however WebSocket connections themselves
  // survive hibernation via the Hibernation API (acceptWebSocket).
  private sessions = new Map<WebSocket, WsSessionMeta>();
  private presence = new Map<string, PresenceState>();
  private persistTimer: ReturnType<typeof setTimeout> | undefined;
  /** When each user's presence last went out, and the send waiting for its turn. */
  private readonly presenceSentAt = new Map<string, number>();
  private readonly presencePending = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly eventLog: SpaceEventLog;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.eventLog = new SpaceEventLog(ctx.storage.sql);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS presence (
      user_id TEXT PRIMARY KEY, file_path TEXT, cursor_line INTEGER, cursor_col INTEGER, last_seen INTEGER NOT NULL)`);
    for (const row of ctx.storage.sql.exec<PresenceState>("SELECT user_id, file_path, cursor_line, cursor_col, last_seen FROM presence")) {
      if (row.last_seen >= Date.now() - 60_000) this.presence.set(row.user_id, row);
    }
  }

  private schedulePresencePersistence(): void {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      this.persistTimer = undefined;
      const cutoff = Date.now() - 60_000;
      this.ctx.storage.sql.exec("DELETE FROM presence WHERE last_seen < ?", cutoff);
      for (const value of this.presence.values()) {
        if (value.last_seen < cutoff) { this.presence.delete(value.user_id); continue; }
        this.ctx.storage.sql.exec(`INSERT INTO presence VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET file_path=excluded.file_path, cursor_line=excluded.cursor_line,
          cursor_col=excluded.cursor_col, last_seen=excluded.last_seen`, value.user_id, value.file_path,
          value.cursor_line, value.cursor_col, value.last_seen);
      }
    }, 500);
  }

  /** At most one presence update per user per second; the newest position always goes out. */
  private sendPresence(userId: string, spaceId: string | undefined): void {
    if (this.presencePending.has(userId)) return;
    const flush = () => {
      this.presencePending.delete(userId);
      const value = this.presence.get(userId);
      if (!value) return;
      this.presenceSentAt.set(userId, Date.now());
      const payload = JSON.stringify({ event: "presence.update", data: value });
      for (const [socket, meta] of this.sessions) {
        if (meta.spaceId !== spaceId) continue;
        try { socket.send(payload); } catch { this.sessions.delete(socket); }
      }
    };
    const wait = (this.presenceSentAt.get(userId) ?? 0) + PRESENCE_INTERVAL_MS - Date.now();
    if (wait <= 0) flush();
    else this.presencePending.set(userId, setTimeout(flush, wait));
  }

  /** Rehydrate a hibernation-surviving socket into the active session index. The WebSocket
   * attachment is authoritative; the tag fallback keeps older connections readable after a
   * deploy that predates attachment metadata. Every inbound event goes through this helper so a
   * socket that wakes the DO is immediately eligible for the next broadcast. */
  private restoreSession(ws: WebSocket): WsSessionMeta | undefined {
    const existing = this.sessions.get(ws);
    if (existing) return existing;
    const restored = restoreWsSessionMeta(
      ws.deserializeAttachment() as WsSessionMeta | null,
      this.ctx.getTags(ws),
    );
    if (restored) this.sessions.set(ws, restored);
    return restored;
  }

  /** D20.M3.3: after a reconnect, send the events this socket may see after `rawLastSeq`, or one
   * `resync_required` notice when the buffer no longer covers the gap. Audience is re-checked per event. */
  private replayTo(ws: WebSocket, meta: WsSessionMeta, rawLastSeq: string): void {
    const spaceId = meta.spaceId;
    if (!spaceId) return;
    const lastSeq = /^\d{1,12}$/.test(rawLastSeq) ? Number(rawLastSeq) : -1;
    const result = this.eventLog.replay(spaceId, lastSeq);
    if (result.kind === "resync_required") {
      ws.send(JSON.stringify({ event: "resync_required", data: { spaceId, latestSeq: result.latestSeq } }));
      return;
    }
    for (const logged of result.events) {
      if (socketMayReceive(meta, spaceId, logged.audience)) ws.send(JSON.stringify({ event: logged.event, data: logged.data, seq: logged.seq }));
    }
  }

  /** Dispatch a canvas action through the authenticated agent route and report the
   * observation back to the originating socket. The accepted event is intentionally
   * separate from the result so the UI can show a running state while the planner works. */
  private async dispatchUiAction(ws: WebSocket, meta: WsSessionMeta, event: UiActionEvent): Promise<void> {
    const requestId = typeof event.requestId === "string" ? event.requestId : undefined;
    const sendResult = (type: string, fields: Record<string, unknown> = {}) => ws.send(JSON.stringify({ type, action: event.action,
      ...(requestId ? { request_id: requestId } : {}), ...fields }));
    if (!this.env.AGENTS_WORKER) {
      sendResult("mcp.ui_action.failed", { error: "agent_worker_unavailable" });
      return;
    }

    const payload = event.payload && typeof event.payload === "object" && !Array.isArray(event.payload) ? event.payload : {};
    const nodeId = typeof (payload as Record<string, unknown>).nodeId === "string" ? String((payload as Record<string, unknown>).nodeId) : "";
    if (actionIsDocumentMutation(event.action) && nodeId && typeof event.projectId === "string") {
      const leaseResponse = await traced(this.env.AGENTS_WORKER).fetch(await signInternalRequest(new Request("http://agents/internal/document-node-lease/status", {
        method: "POST",
        headers: { "content-type": "application/json", "x-naelao-tenant-id": meta.tenantId, "x-naelao-internal-token": await mintInternalToken(this.env.PLATFORM_SECRET, meta.tenantId) },
        body: JSON.stringify({ tenant_id: meta.tenantId, space_id: meta.spaceId, project_id: event.projectId, node_id: nodeId, holder_id: meta.userId, holder_type: "HUMAN" }),
      }), this.env.PLATFORM_SECRET));
      if (!leaseResponse.ok) {
        sendResult("mcp.ui_action.failed", { error: "node_lease_check_unavailable" });
        return;
      }
      const status = await leaseResponse.json<{ active?: boolean; holder_type?: string; holder_id?: string }>();
      if (blocksNodeEdit(status, meta.userId!)) {
        sendResult("mcp.ui_action.blocked", { error: "document_node_locked", node_id: nodeId });
        return;
      }
    }
    const escapedPayload = JSON.stringify(payload).replace(/[<&]/g, c => c === "<" ? "\\u003c" : "\\u0026");
    const action = event.action as string;
    const goal = `<ui_action_event user="${meta.userId!.replace(/[\"&<>]/g, "_")}" action="${action.replace(/[\"&<>]/g, "_")}" payload="${escapedPayload.replace(/"/g, "&quot;")}" />`;
    const runResponse = await traced(this.env.AGENTS_WORKER).fetch(await signInternalRequest(new Request(`http://agents/agents/${encodeURIComponent(meta.agentId!)}/script/run`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-naelao-tenant-id": meta.tenantId,
        "x-naelao-space-id": meta.spaceId!,
        "x-naelao-user-id": meta.userId!,
        "x-naelao-internal-token": await mintInternalToken(this.env.PLATFORM_SECRET, meta.tenantId),
      },
      body: JSON.stringify({ goal, spaceId: meta.spaceId, projectId: event.projectId, sessionId: meta.sessionId, context: { immediate: true, source: "mcp_ui" } }),
    }), this.env.PLATFORM_SECRET));
    const body = await runResponse.json<unknown>().catch(() => null);
    if (!runResponse.ok) {
      sendResult("mcp.ui_action.failed", { status: runResponse.status, error: "agent_action_failed" });
      return;
    }
    const record = body !== null && typeof body === "object" ? body as Record<string, unknown> : {};
    sendResult(runResponse.status === 202 ? "mcp.ui_action.queued" : "mcp.ui_action.completed", {
      run_id: typeof record.run_id === "string" ? record.run_id : typeof record.id === "string" ? record.id : undefined,
      result: body,
    });
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.body && request.method !== "GET" && request.method !== "HEAD") {
      try { request = new Request(request, { body: await readBoundedRequestBytes(request, 1024 * 1024) }); }
      catch (error) {
        if (error instanceof RequestBodyTooLargeError) return Response.json({ error_code: "request_body_too_large" }, { status: 413 });
        return Response.json({ error_code: "invalid_request_body" }, { status: 400 });
      }
    }
    const url = new URL(request.url);
    // A browser cannot set headers on a WebSocket, so an upgrade may name its tenant in the query. Either
    // way the signed ticket below is what is trusted.
    const tenantId = request.headers.get("x-naelao-tenant-id") ?? (url.pathname === "/ws" ? url.searchParams.get("tenantId") ?? "" : "");

    if (url.pathname === "/ws") {
      // WebSocket upgrade
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("Expected WebSocket upgrade", { status: 400 });
      }

      // D14-01: the upgrade must carry a platform-signed ticket for this tenant/Space/user.
      // A forged tenant header or query value alone is refused.
      const ticketScope = {
        tenantId,
        spaceId: url.searchParams.get("spaceId") ?? undefined,
        userId: url.searchParams.get("userId") ?? undefined,
      };
      const ticketOk = await verifyWsTicket(this.env.PLATFORM_SECRET, url.searchParams.get("ticket") ?? "", ticketScope, Math.floor(Date.now() / 1000));
      if (!ticketOk) {
        return new Response(JSON.stringify({ error_code: "unauthorized", message: "Invalid or missing WebSocket ticket" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }

      // G-AL03: Reject WebSocket upgrades from unauthorized origins
      const origin = request.headers.get("Origin");
      if (!isAllowedOrigin(origin, this.env)) {
        return new Response(JSON.stringify({ error_code: "forbidden", message: "WebSocket origin not allowed" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        });
      }

      const pair = new WebSocketPair();
      const [client, server] = [pair[0], pair[1]] as [WebSocket, WebSocket];

      // Use Hibernation API so CF can sleep the DO between messages
      this.ctx.acceptWebSocket(server);

      const spaceId = url.searchParams.get("spaceId") ?? undefined;
      const userId = url.searchParams.get("userId") ?? undefined;
      const agentId = url.searchParams.get("agentId") ?? undefined;
      const sessionId = url.searchParams.get("sessionId") ?? undefined;
      // Set by the router on its public path: that socket only receives.
      const receiveOnly = request.headers.get("x-naelao-ws-receive-only") === "1";
      const meta: WsSessionMeta = { tenantId, ...(spaceId !== undefined ? { spaceId } : {}), ...(userId ? { userId } : {}), ...(agentId ? { agentId } : {}), ...(sessionId ? { sessionId } : {}), ...(receiveOnly ? { receiveOnly } : {}) };
      this.sessions.set(server, meta);
      server.serializeAttachment(meta);
      const lastSeqParam = url.searchParams.get("lastSeq");
      if (lastSeqParam !== null) this.replayTo(server, meta, lastSeqParam);

      server.addEventListener("close", () => {
        this.sessions.delete(server);
      });
      server.addEventListener("error", () => {
        this.sessions.delete(server);
      });

      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/broadcast" && request.method === "POST") {
      // Internal endpoint: broadcast an event to all connections for this tenant. D20.M3.2: the caller
      // signs the tenant, method, path and exact body with the internal v2 MAC (constant-time, 60 s
      // window). A missing secret fails closed; the raw platform secret is never accepted as a header.
      const rawBody = await request.text();
      const authorized = await verifyInternalTokenV2(
        request.headers.get("x-naelao-internal-token") ?? undefined,
        {
          tenantId,
          userId: "",
          role: "",
          method: request.method,
          path: url.pathname + url.search,
          body: rawBody,
        },
        this.env.PLATFORM_SECRET,
      );
      if (!authorized || !await takeNonce(request, request.headers.get("x-naelao-internal-token") ?? "")) {
        return new Response(JSON.stringify({ error: "forbidden" }), {
          status: 403,
          headers: { "Content-Type": "application/json" },
        });
      }

      let body: BroadcastBody;
      try { body = JSON.parse(rawBody) as BroadcastBody; }
      catch { return Response.json({ error_code: "invalid_json" }, { status: 400 }); }
      // D20.M3.2: a broadcast must name its Space; a missing Space never fans out to the whole tenant.
      if (typeof body.spaceId !== "string" || !body.spaceId) {
        return Response.json({ error_code: "space_id_required" }, { status: 400 });
      }
      const audience = parseBroadcastAudience(body.audience);
      if (!audience.ok) return Response.json({ error_code: audience.reason }, { status: 400 });
      const targetSpaceId = body.spaceId;

      // Re-hydrate sessions from the Hibernation API if the DO woke from sleep
      const activeSockets = this.ctx.getWebSockets();
      for (const ws of activeSockets) {
        this.restoreSession(ws);
      }

      // D20.M3.3: every accepted broadcast gets the next per-Space seq; the seq rides on the envelope.
      const seq = this.eventLog.append(targetSpaceId, body.event, body.data, audience.audience);
      const sequencedPayload = JSON.stringify({ event: body.event, data: body.data, seq });
      let sent = 0;
      for (const [ws, meta] of this.sessions) {
        if (socketMayReceive(meta, targetSpaceId, audience.audience)) {
          try {
            ws.send(sequencedPayload);
            sent++;
          } catch {
            this.sessions.delete(ws);
          }
        }
      }

      return new Response(JSON.stringify({ ok: true, sent }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    return new Response("Not found", { status: 404 });
  }

  // Hibernation API handlers — called by CF when the DO wakes for a WebSocket event
  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    const byteLength = typeof message === "string" ? new TextEncoder().encode(message).byteLength : message.byteLength;
    if (byteLength > 64 * 1024) {
      ws.close(1009, "message too large");
      return;
    }
    // Clients can send ping frames; echo back a pong
    if (typeof message === "string") {
      let parsed: unknown;
      try {
        parsed = JSON.parse(message);
      } catch {
        ws.send(JSON.stringify({ error: "invalid_json" }));
        return;
      }
      if (
        parsed !== null &&
        typeof parsed === "object" &&
        "type" in parsed &&
        (parsed as { type: unknown }).type === "ping"
      ) {
        ws.send(JSON.stringify({ type: "pong" }));
        return;
      }
      if (this.restoreSession(ws)?.receiveOnly) return;
      if (parsed !== null && typeof parsed === "object" && (parsed as { type?: unknown }).type === "presence.update") {
        const meta = this.restoreSession(ws);
        const body = parsed as { file_path?: unknown; cursor_line?: unknown; cursor_col?: unknown };
        if (!meta?.userId) { ws.send(JSON.stringify({ error: "user_identity_required" })); return; }
        const value: PresenceState = {
          user_id: meta.userId,
          file_path: typeof body.file_path === "string" ? body.file_path : null,
          cursor_line: Number.isInteger(body.cursor_line) ? body.cursor_line as number : null,
          cursor_col: Number.isInteger(body.cursor_col) ? body.cursor_col as number : null,
          last_seen: Date.now(),
        };
        this.presence.set(meta.userId, value);
        this.schedulePresencePersistence();
        this.sendPresence(meta.userId, meta.spaceId);
      }
      if (parsed !== null && typeof parsed === "object" && (parsed as { type?: unknown }).type === "mcp.ui_action") {
        const meta = this.restoreSession(ws);
        const event = parsed as UiActionEvent;
        if (!meta?.spaceId || !meta.userId || !meta.agentId || !meta.sessionId || typeof event.action !== "string" || !event.action
          || event.requestId !== undefined && (typeof event.requestId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(event.requestId))) { ws.send(JSON.stringify({ error: "ui_action_context_required" })); return; }
        ws.send(JSON.stringify({ type: "mcp.ui_action.accepted", action: event.action, ...(typeof event.requestId === "string" ? { request_id: event.requestId } : {}) }));
        void this.dispatchUiAction(ws, meta, event).catch(() => {
          try { ws.send(JSON.stringify({ type: "mcp.ui_action.failed", action: event.action, ...(typeof event.requestId === "string" ? { request_id: event.requestId } : {}), error: "agent_action_failed" })); } catch { /* closed socket */ }
        });
      }
    }
  }

  override webSocketClose(ws: WebSocket, _code: number, _reason: string, _wasClean: boolean): void {
    this.sessions.delete(ws);
  }

  override webSocketError(ws: WebSocket, _error: unknown): void {
    this.sessions.delete(ws);
  }
}
traceClass(WsHubDO);

/** The Space a request is about: the upgrade names it in the query, a broadcast in its body. */
async function requestedSpaceId(request: Request, url: URL): Promise<string> {
  if (url.pathname === "/ws") return url.searchParams.get("spaceId") ?? "";
  if (url.pathname !== "/broadcast" || request.method !== "POST") return "";
  try {
    const bytes = await readBoundedRequestBytes(request.clone(), 1024 * 1024);
    const spaceId = (JSON.parse(new TextDecoder().decode(bytes)) as BroadcastBody).spaceId;
    return typeof spaceId === "string" ? spaceId : "";
  } catch {
    return ""; // the hub refuses it with the reason
  }
}

// Main worker — routes WebSocket upgrades and broadcast calls to the Space's WsHubDO
export default traceHandlers({
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!env.PLATFORM_SECRET) {
      return new Response(
        JSON.stringify({ error_code: "internal_error", message: "Missing PLATFORM_SECRET" }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    }

    const url = new URL(request.url);
    const tenantId = request.headers.get("x-naelao-tenant-id") ?? (url.pathname === "/ws" ? url.searchParams.get("tenantId") ?? "" : "");

    if (!tenantId) {
      return new Response(
        JSON.stringify({ error_code: "unauthorized", message: "Missing tenant" }),
        { status: 401, headers: { "Content-Type": "application/json" } }
      );
    }

    // D20.M3.4: one hub per Space, so one busy tenant is not one object. Every socket and broadcast
    // names its Space; a request without one reaches the tenant's hub, which refuses or ignores it.
    const spaceId = await requestedSpaceId(request, url);
    const doId = env.WS_HUB.idFromName(spaceId ? `ws:${tenantId}:${spaceId}` : `ws:${tenantId}`);
    const stub = env.WS_HUB.get(doId);

    // Forward the request to the DO, preserving all headers and body
    return traced(stub).fetch(await upgradeInternalRequest(request, env.PLATFORM_SECRET));
  },
}) satisfies ExportedHandler<Env>;
