/**
 * Live updates in a chat app: while a run works, each step's short update is sent as its own message.
 * Where to send it is signed by the chat's own handler, so a run request cannot name another chat.
 */
export interface ChannelUpdates { channel: "telegram"; to: string; threadId?: string; signature: string }
type Target = Omit<ChannelUpdates, "signature">;

const MAX_UPDATES_PER_RUN = 12;

async function sign(secret: string, tenantId: string, sessionId: string, target: Target): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(JSON.stringify([tenantId, sessionId, target.channel, target.to, target.threadId ?? null])));
  return [...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function signChannelUpdates(secret: string, tenantId: string, sessionId: string, target: Target): Promise<ChannelUpdates> {
  return { ...target, signature: await sign(secret, tenantId, sessionId, target) };
}

export async function verifiedChannelUpdates(secret: string, tenantId: string, sessionId: string, value: unknown): Promise<ChannelUpdates | undefined> {
  const updates = value as ChannelUpdates | undefined;
  if (!updates || updates.channel !== "telegram" || typeof updates.to !== "string" || typeof updates.signature !== "string"
    || (updates.threadId !== undefined && typeof updates.threadId !== "string")) return undefined;
  const { signature, ...target } = updates;
  return signature === await sign(secret, tenantId, sessionId, target) ? updates : undefined;
}

/** Sends a finished step's update once. Partial text and the final answer are not updates. */
export function channelProgressReporter(send: (text: string, index: number) => void) {
  const sent = new Set<string>();
  return (checkpoint: { phase?: string | undefined; detail?: string | undefined; partial?: boolean | undefined; message?: string | undefined; narration?: string | undefined }) => {
    if (checkpoint.partial || checkpoint.phase !== "reason" || checkpoint.detail === "answer" || checkpoint.detail === "ask") return;
    const text = (checkpoint.message ?? checkpoint.narration ?? "").trim();
    if (!text || sent.has(text) || sent.size >= MAX_UPDATES_PER_RUN) return;
    sent.add(text);
    send(text.slice(0, 1_000), sent.size);
  };
}

/** Part 34: a Telegram group has negative ids, and anyone in it may read the reply, guests included. The value only
 *  ever narrows what a run reads, so it needs no signature check here. */
export function isOutsideGroupChat(updates: unknown): boolean {
  const to = (updates as Partial<ChannelUpdates> | undefined)?.to;
  return typeof to === "string" && /(^|:)-\d/.test(to);
}
