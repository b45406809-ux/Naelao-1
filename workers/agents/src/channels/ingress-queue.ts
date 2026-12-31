import { tracedQueue } from "@naelao/tracing";
/**
 * Ack fast, work later (spec D12.M1.2). A verified channel webhook is stored and put on a queue, the provider
 * gets 200 at once, and the queue replays it through the same route. A replay that fails is retried by the
 * queue, so a message is not lost when the Agent DO is down.
 */
export interface ChannelIngressQueueMessage {
  type: "channel_ingress";
  channel: string;
  /** "platform" for the shared platform bot, whose Space is only known once the message is handled. */
  spaceId: string;
  /** A Space's webhook is stored in R2 under its prefix. */
  objectKey?: string;
  /** A platform webhook has no Space prefix to be erased with, so it travels in the message itself. */
  stored?: Stored;
  request_id?: string;
}

export const INGRESS_MARKER_HEADER = "x-naelao-ingress-replay";
/** `path` is set when the webhook did not arrive on the generic channel route. */
export type Stored = { headers: Record<string, string>; rawBody: string; path?: string };

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Proves a request was made by our own consumer for exactly this body, channel and Space. */
export async function ingressMarker(secret: string, channel: string, spaceId: string, rawBody: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`channel-ingress\n${channel}\n${spaceId}\n${rawBody}`)));
}

export async function isIngressReplay(secret: string, channel: string, spaceId: string, rawBody: string, given: string | undefined): Promise<boolean> {
  if (!given) return false;
  const expected = await ingressMarker(secret, channel, spaceId, rawBody);
  let different = given.length ^ expected.length;
  for (let i = 0; i < expected.length; i++) different |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return different === 0;
}

/** False means the caller should handle the webhook itself: nothing is acknowledged that was not stored. */
export async function enqueueIngress(
  env: { SCRIPTS_R2?: R2Bucket | undefined; CHANNEL_SESSIONS?: { send(message: ChannelIngressQueueMessage): Promise<unknown> } | undefined },
  input: { channel: string; spaceId: string; headers: Record<string, string>; rawBody: string; path?: string; requestId?: string | undefined },
): Promise<boolean> {
  if (!env.SCRIPTS_R2 || !env.CHANNEL_SESSIONS) return false;
  const digest = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input.rawBody)));
  // Under the Space's prefix, so erasing the Space erases it.
  const objectKey = `spaces/${input.spaceId}/channel-ingress/${input.channel}/${digest}.json`;
  try {
    await env.SCRIPTS_R2.put(objectKey, JSON.stringify({ headers: input.headers, rawBody: input.rawBody, ...(input.path ? { path: input.path } : {}) } satisfies Stored));
    await tracedQueue(env.CHANNEL_SESSIONS).send({ type: "channel_ingress", channel: input.channel, spaceId: input.spaceId, objectKey, ...(input.requestId ? { request_id: input.requestId } : {}) });
    return true;
  } catch (error) {
    console.error(`[channel-ingress] could not queue channel=${input.channel}:`, error instanceof Error ? error.message : String(error));
    return false;
  }
}

/** As above, for the shared platform bot. A body too large for a queue message is handled inline. */
export async function enqueuePlatformIngress(
  env: { CHANNEL_SESSIONS?: { send(message: ChannelIngressQueueMessage): Promise<unknown> } | undefined },
  input: { channel: string; headers: Record<string, string>; rawBody: string; requestId?: string | undefined },
): Promise<boolean> {
  const stored: Stored = { headers: input.headers, rawBody: input.rawBody };
  if (!env.CHANNEL_SESSIONS || new TextEncoder().encode(JSON.stringify(stored)).byteLength > 100_000) return false;
  try {
    await tracedQueue(env.CHANNEL_SESSIONS).send({ type: "channel_ingress", channel: input.channel, spaceId: "platform", stored,
      ...(input.requestId ? { request_id: input.requestId } : {}) });
    return true;
  } catch (error) {
    console.error(`[channel-ingress] could not queue platform channel=${input.channel}:`, error instanceof Error ? error.message : String(error));
    return false;
  }
}

/** Throws when the message should be tried again. */
export async function replayIngress(
  env: { SCRIPTS_R2?: R2Bucket | undefined; PLATFORM_SECRET: string },
  message: ChannelIngressQueueMessage,
  deliver: (request: Request) => Promise<Response>,
): Promise<void> {
  let stored = message.stored;
  let path = `/channels/platform-inbound/${encodeURIComponent(message.channel)}`;
  if (!stored) {
    if (!env.SCRIPTS_R2 || !message.objectKey) throw new Error("channel_ingress_storage_unavailable");
    const object = await env.SCRIPTS_R2.get(message.objectKey);
    if (!object) return; // Already handled.
    stored = JSON.parse(await object.text()) as Stored;
    path = stored.path ?? `/channels/${encodeURIComponent(message.channel)}/inbound/${encodeURIComponent(message.spaceId)}`;
  }
  const response = await deliver(new Request(`http://agents-worker${path}`, {
    method: "POST",
    headers: { ...stored.headers, [INGRESS_MARKER_HEADER]: await ingressMarker(env.PLATFORM_SECRET, message.channel, message.spaceId, stored.rawBody) },
    body: stored.rawBody,
  }));
  if (response.status >= 500 || response.status === 429) throw new Error(`channel_ingress_replay_${response.status}`);
  if (message.objectKey) await env.SCRIPTS_R2!.delete(message.objectKey);
}
