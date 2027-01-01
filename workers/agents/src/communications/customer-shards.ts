// D12.M3.3: a bot's customer chats are spread over N more Durable Objects, chosen by sender, so many customers are
// not answered one after another. The bot's own object keeps everything else (owner and member chats, memory, and
// customer chats begun before the split). This stands in front of the bot's object: a customer's message goes to
// their part, lists are asked of every part and joined, and an action on one chat goes to the part that has it.
import { getAdapter } from "../launchpad/channels.js";
import { traced } from "@naelao/tracing";
import { resignForwardedRequest } from "@naelao/http";

export const MAX_CUSTOMER_SHARDS = 16;

/** CUSTOMER_CHAT_SHARDS. Unset, 0, 1 or nonsense: not split. */
export function customerShardCount(value: unknown): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 1 ? Math.min(n, MAX_CUSTOMER_SHARDS) : 0;
}

/** FNV-1a: the same sender always lands in the same part. Changing N moves senders, and their history stays behind. */
export function customerShard(sender: string, count: number): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < sender.length; i++) hash = Math.imul(hash ^ sender.charCodeAt(i), 0x01000193) >>> 0;
  return hash % count;
}

export interface ShardStub { fetch(request: Request): Promise<Response> }
type Row = Record<string, unknown>;

const INBOUND = /^\/channels\/([^/]+)\/inbound$/;
/** One chat's action: exactly one part knows the event; the others answer 404 before doing anything. */
const FIND = /^\/(channels\/extensions\/inbox\/(notes|assign|takeover|reply|delete-conversation|export)|channel-extension-replay|runs\/[^/]+\/trace)$/;
/** Must reach every part. */
const EVERY = /^\/(channels\/heartbeat|channels\/extensions\/session-state|project\/hibernate|channels\/sessions\/[^/]+\/(resume|takeover)|channels\/extensions\/inbox\/sla)$/;

/** The sender of a message that belongs to a customer, or null for anything that stays with the bot. */
async function customerSender(channel: string, request: Request): Promise<string | null> {
  const body = await request.clone().json().catch(() => null) as { extensionInstanceId?: unknown; memberUserId?: unknown; telegramBotId?: unknown; raw?: Row } | null;
  if (!body?.extensionInstanceId || body.memberUserId || body.telegramBotId || !body.raw) return null;
  try {
    return getAdapter(channel)?.normalizeInbound(body.raw)?.channel_user_id || null;
  } catch {
    return null;
  }
}

/** D14-07: a signed internal token is good for one use, so each part gets its own signature. */
async function copyFor(request: Request, secret: string | undefined): Promise<Request> {
  const copy = request.clone() as Request;
  return secret ? resignForwardedRequest(copy, secret) : copy;
}

async function every(parts: ShardStub[], request: Request, secret: string | undefined): Promise<Response | Row[]> {
  const responses = await Promise.all(parts.map(async (part) => traced(part).fetch(await copyFor(request, secret))));
  const failed = responses.find((response) => !response.ok);
  return failed ?? Promise.all(responses.map((response) => response.json() as Promise<Row>));
}

const rows = (bodies: Row[], key: string): Row[] => bodies.flatMap((body) => (body[key] as Row[] | undefined) ?? []);
const by = (key: string) => (a: Row, b: Row) => String(a[key] ?? "").localeCompare(String(b[key] ?? ""), "en", { numeric: true });

/** Counts add up, lists join, "any" for flags; anything else is the bot's own answer. */
function combine(bodies: Row[]): Row {
  const out: Row = { ...bodies[0] };
  for (const body of bodies.slice(1)) {
    for (const [key, value] of Object.entries(body)) {
      const held = out[key];
      if (typeof value === "number" && key.endsWith("At")) out[key] = typeof held === "number" ? Math.min(held, value) : value; // the soonest
      else if (typeof value === "number") out[key] = (typeof held === "number" ? held : 0) + value;
      else if (Array.isArray(value)) out[key] = [...(Array.isArray(held) ? held : []), ...value];
      else if (typeof value === "boolean") out[key] = held === true || value;
      else if (held === undefined || held === null) out[key] = value;
    }
  }
  return out;
}

export async function customerChatFetch(request: Request, bot: ShardStub, shards: ShardStub[], secret?: string): Promise<Response> {
  const url = new URL(request.url), path = url.pathname, method = request.method;
  const all = [bot, ...shards];
  const shardOf = (sender: string) => shards[customerShard(sender, shards.length)]!;

  const inbound = method === "POST" ? INBOUND.exec(path) : null;
  if (inbound) {
    const sender = await customerSender(inbound[1]!, request);
    return traced(sender ? shardOf(sender) : bot).fetch(request);
  }
  if (method === "GET" && path === "/channels/website/messages") {
    const bodies = await every([shardOf(url.searchParams.get("visitor") ?? ""), bot], request, secret);
    if (bodies instanceof Response) return bodies;
    return Response.json({ held: bodies.some((body) => body["held"] === true), messages: rows(bodies, "messages").sort(by("created_at")) });
  }
  if (method === "GET" && (path === "/channels/sessions" || path === "/channels/unanswered")) {
    const bodies = await every(all, request, secret);
    if (bodies instanceof Response) return bodies;
    const sessions = path === "/channels/sessions";
    const list = sessions ? rows(bodies, "sessions").sort(by("last_seen")).reverse().slice(0, 200) : rows(bodies, "pending").sort(by("created_at")).slice(0, 100);
    return Response.json({ [sessions ? "sessions" : "pending"]: list, count: list.length });
  }
  if (method === "GET" && path === "/channels/extensions/inbox") {
    const bodies = await every(all, request, secret);
    if (bodies instanceof Response) return bodies;
    const limit = Math.max(1, Math.min(Number(url.searchParams.get("limit") ?? 50) || 50, 100));
    const newest = rows(bodies, "events").sort((a, b) => Number(b["created_at"]) - Number(a["created_at"]) || (String(a["event_id"]) < String(b["event_id"]) ? 1 : -1));
    const events = newest.slice(0, limit), last = events.length === limit ? events[events.length - 1] : undefined;
    return Response.json({ events, next_before: last ? Number(last["created_at"]) : null, next_before_id: last ? String(last["event_id"]) : null });
  }
  if (method === "GET" && path === "/channels/extensions/inbox/sla") return traced(bot).fetch(request); // PUT reaches every part.
  if (FIND.test(path)) {
    for (const part of shards) {
      const response = await traced(part).fetch(await copyFor(request, secret));
      if (response.status !== 404) return response;
      await response.body?.cancel();
    }
    return traced(bot).fetch(await copyFor(request, secret));
  }
  if (EVERY.test(path)) {
    const bodies = await every(all, request, secret);
    if (bodies instanceof Response) return bodies;
    return Response.json(path === "/channels/extensions/inbox/sla" ? bodies[0] : combine(bodies));
  }
  return traced(bot).fetch(request);
}
