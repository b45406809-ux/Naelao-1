// D14-01: a WebSocket upgrade must carry a ticket signed with the platform secret. The ticket binds
// the tenant, Space and user it was issued for, and expires. A client-supplied tenant header or
// query value alone is never trusted.
export interface WsTicketScope {
  tenantId: string;
  spaceId?: string | undefined;
  userId?: string | undefined;
}

function payload(scope: WsTicketScope, exp: number): string {
  return [scope.tenantId, scope.spaceId ?? "", scope.userId ?? "", String(exp)].join("|");
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Ticket format: `<exp unix seconds>.<hex HMAC-SHA256>`. */
export async function signWsTicket(secret: string, scope: WsTicketScope, expUnixSeconds: number): Promise<string> {
  return `${expUnixSeconds}.${await hmacHex(secret, payload(scope, expUnixSeconds))}`;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyWsTicket(secret: string, ticket: string, scope: WsTicketScope, nowUnixSeconds: number): Promise<boolean> {
  if (!secret || !ticket) return false;
  const dot = ticket.indexOf(".");
  if (dot <= 0) return false;
  const exp = Number(ticket.slice(0, dot));
  if (!Number.isSafeInteger(exp) || exp < nowUnixSeconds) return false;
  const expected = await hmacHex(secret, payload(scope, exp));
  return constantTimeEqual(ticket.slice(dot + 1), expected);
}
