import { API_URL, apiFetch } from "./api/core";
import type { SessionCredentials } from "./api/core";

/** D04.W10: listen for new messages in one group chat. Returns a function that stops listening. */
export function watchGroupChat(spaceId: string, sessionId: string, session: SessionCredentials, onMessage: () => void): () => void {
  let socket: WebSocket | null = null;
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  // D20.M3.3: the newest sequence number seen, sent on reconnect so the hub replays what was missed.
  let lastSeq: number | null = null;
  const open = async (delayMs: number) => {
    const reconnect = () => { if (!stopped) retry = setTimeout(() => void open(Math.min(delayMs * 2, 60_000)), delayMs); };
    try {
      const { ticket, tenant_id } = await apiFetch<{ ticket: string; tenant_id: string }>(`/v1/spaces/${encodeURIComponent(spaceId)}/ws-ticket`, { method: "POST", session, body: "{}" });
      if (stopped) return;
      const url = new URL("/v1/realtime", API_URL);
      url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
      url.search = new URLSearchParams({ spaceId, userId: session.endUserId, tenantId: tenant_id, ticket, ...(lastSeq === null ? {} : { lastSeq: String(lastSeq) }) }).toString();
      socket = new WebSocket(url);
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(String(event.data)) as { event?: string; seq?: number; data?: { session_id?: string; latestSeq?: number } };
          if (typeof message.seq === "number") lastSeq = message.seq;
          // The hub no longer holds everything missed: read the chat again instead.
          if (message.event === "resync_required") { lastSeq = message.data?.latestSeq ?? null; onMessage(); return; }
          if (message.event === "chat.message" && message.data?.session_id === sessionId) onMessage();
        } catch { /* not an event for this chat */ }
      };
      socket.onclose = reconnect;
    } catch {
      reconnect();
    }
  };
  if (typeof WebSocket !== "undefined") void open(2_000);
  return () => { stopped = true; clearTimeout(retry); socket?.close(); };
}
