// D14-01b: the router mints the WebSocket ticket that workers/ws-gateway verifies on upgrade.
// This is a copy of signWsTicket from workers/ws-gateway/src/ws-ticket.ts (the verifier and the
// canonical payload format). Keep the two in sync: payload is tenantId|spaceId|userId|exp, and the
// ticket is `<exp unix seconds>.<hex HMAC-SHA256>` keyed by PLATFORM_SECRET.
export interface WsTicketScope {
  tenantId: string;
  spaceId?: string | undefined;
  userId?: string | undefined;
}

/** Ticket lifetime. The browser opens the WebSocket immediately after minting. */
export const WS_TICKET_TTL_SECONDS = 120;

function payload(scope: WsTicketScope, exp: number): string {
  return [scope.tenantId, scope.spaceId ?? "", scope.userId ?? "", String(exp)].join("|");
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function signWsTicket(secret: string, scope: WsTicketScope, expUnixSeconds: number): Promise<string> {
  return `${expUnixSeconds}.${await hmacHex(secret, payload(scope, expUnixSeconds))}`;
}
