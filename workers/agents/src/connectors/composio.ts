// D11.8.11: the Composio client lives in @naelao/http; this file keeps the connect ticket.
export { deleteComposioConnection, startComposioLink, getComposioConnectionStatus, listComposioToolkits, getComposioToolkit, ensureComposioAuthConfig, type ComposioLinkResult, type ComposioConnectionStatus, type ComposioToolkit, type ComposioToolkitPage } from "@naelao/http";

// ── Ticket (mirrors oauth.ts's issueOAuthTicket/consumeOAuthTicket precedent: a short-lived,
// single-use, server-held record rather than putting any state in a browser-navigable URL) ──

export interface ProviderConnectTicket {
  spaceId: string;
  tenantId: string;
  userId: string;
  returnUrl: string;
  platform: string;
  connectionId: string;
  /** The shared Project this account is for; unset for a Space connection. */
  sharedProjectId?: string;
  /** Set for a further account of an app: the name this one is registered under. */
  registerAs?: string;
  /**
   * What `platform` was resolved to at START time (directory.ts). Carried rather than re-derived
   * in the callback so the two halves of a flow can never disagree — and because a directory app
   * has no catalogue row for the callback to look up at all.
   *
   * Optional: a ticket minted before this existed (10-minute TTL, so at most one deploy's worth)
   * still parses, and the callback falls back to catalogue lookup for those.
   */
  provider?: "composio" | "pipedream";
  /** The name the MCP server is registered under — the curated connector id, or a directory
   *  app's bare slug. */
  connectorId?: string;
  /** The provider toolkit slug used to confirm connection status. */
  appSlug?: string;
}

const PROVIDER_TICKET_TTL_SECONDS = 600;

/** Exported so the /provider-connect/start route can pre-generate the ticket id (it must appear
 *  in Composio's callback_url BEFORE the connection — and therefore connectionId — exists), then
 *  write the KV entry itself under this same key once startComposioLink returns. */
export function providerTicketKey(ticket: string): string {
  return `connector-provider-ticket:${ticket}`;
}

export async function issueProviderConnectTicket(kv: KVNamespace, data: ProviderConnectTicket): Promise<string> {
  const ticket = crypto.randomUUID();
  await kv.put(providerTicketKey(ticket), JSON.stringify(data), { expirationTtl: PROVIDER_TICKET_TTL_SECONDS });
  return ticket;
}

/** Single-use: a replayed callback URL (browser history, proxy log) can never redeem twice. */
export async function consumeProviderConnectTicket(kv: KVNamespace, ticket: string): Promise<ProviderConnectTicket | null> {
  const raw = await kv.get(providerTicketKey(ticket));
  if (!raw) return null;
  await kv.delete(providerTicketKey(ticket));
  try {
    return JSON.parse(raw) as ProviderConnectTicket;
  } catch {
    return null;
  }
}
