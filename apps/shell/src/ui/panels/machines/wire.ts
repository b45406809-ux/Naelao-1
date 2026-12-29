"use client";

import * as React from "react";
import type { Project, SessionCredentials } from "@/lib/api";

type Payload = Record<string, unknown>;
/** The live line to a bot's computer: what its programs print, and what an open app asks the bot to do. */
export function useBotWire(spaceId: string, session: SessionCredentials, bot: Project | undefined) {
  const [lines, setLines] = React.useState<string[]>([]);
  const socket = React.useRef<WebSocket | null>(null);
  const botId = bot?.id, agentId = bot?.default_agent_id ?? "naelao-agent", me = session.endUserId;
  React.useEffect(() => {
    setLines([]);
    const base = process.env.NEXT_PUBLIC_WS_GATEWAY_URL;
    if (!base || !botId) return;
    const url = new URL("/ws", base);
    for (const [key, value] of Object.entries({ spaceId, userId: me, agentId, sessionId: `canvas:${botId}` })) url.searchParams.set(key, value);
    const wire = new WebSocket(url);
    socket.current = wire;
    wire.onmessage = (event) => {
      let message: { type?: string; line?: string };
      try { message = JSON.parse(String(event.data)) as typeof message; } catch { return; }
      if (message.type === "container.output" && message.line) setLines((now) => [...now.slice(-999), message.line!]);
      else if (message.type?.startsWith("mcp.ui_action.")) window.dispatchEvent(new CustomEvent("naelao:mcp-ui-result", { detail: message }));
    };
    return () => { socket.current = null; wire.close(); };
  }, [spaceId, botId, agentId, me]);
  const send = React.useCallback((action: string, payload: Payload = {}, requestId?: string) => {
    const event = { type: "mcp.ui_action", projectId: botId, user: me, action, payload, ...(requestId ? { requestId } : {}) };
    window.dispatchEvent(new CustomEvent("naelao:mcp-ui-action", { detail: event }));
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify(event));
    else if (requestId) window.dispatchEvent(new CustomEvent("naelao:mcp-ui-result", { detail: { type: "mcp.ui_action.failed", action, request_id: requestId, error: "action_transport_unavailable" } }));
  }, [botId, me]);
  return { lines, send };
}
