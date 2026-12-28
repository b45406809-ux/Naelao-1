import { describe, expect, it } from "vitest";
import { enqueueIngress, INGRESS_MARKER_HEADER, isIngressReplay, replayIngress, type ChannelIngressQueueMessage } from "./ingress-queue.js";
import { isChannelSessionQueueMessage } from "./session-queue.js";

function fakeEnv() {
  const objects = new Map<string, string>();
  const sent: ChannelIngressQueueMessage[] = [];
  return {
    objects, sent,
    PLATFORM_SECRET: "platform",
    SCRIPTS_R2: {
      put: async (k: string, v: string) => { objects.set(k, v); },
      get: async (k: string) => (objects.has(k) ? { text: async () => objects.get(k)! } : null),
      delete: async (k: string) => { objects.delete(k); },
    } as unknown as R2Bucket,
    CHANNEL_SESSIONS: { send: async (m: ChannelIngressQueueMessage) => { sent.push(m); } },
  };
}
const input = { channel: "slack", spaceId: "space-1", headers: { "content-type": "application/json" }, rawBody: '{"text":"hi"}' };

describe("channel ingress queue (D12.M1.2)", () => {
  it("keeps a failed delivery for another try and drops it once handled", async () => {
    const env = fakeEnv();
    expect(await enqueueIngress(env, input)).toBe(true);
    const message = env.sent[0]!;
    expect(isChannelSessionQueueMessage(message)).toBe(true);
    await expect(replayIngress(env, message, async () => new Response("down", { status: 503 }))).rejects.toThrow("channel_ingress_replay_503");
    expect(env.objects.size).toBe(1);
    let delivered = 0;
    const deliver = async (request: Request) => {
      delivered++;
      const body = await request.text();
      expect(await isIngressReplay("platform", "slack", "space-1", body, request.headers.get(INGRESS_MARKER_HEADER)!)).toBe(true);
      return Response.json({ ok: true });
    };
    await replayIngress(env, message, deliver);
    await replayIngress(env, message, deliver);
    expect(delivered).toBe(1);
    expect(env.objects.size).toBe(0);
  });

  it("marks only the body, channel and Space it was made for", async () => {
    const env = fakeEnv();
    await enqueueIngress(env, input);
    let marker = "";
    await replayIngress(env, env.sent[0]!, async (request) => { marker = request.headers.get(INGRESS_MARKER_HEADER)!; return new Response(null); });
    expect(await isIngressReplay("platform", "slack", "space-2", input.rawBody, marker)).toBe(false);
    expect(await isIngressReplay("platform", "slack", "space-1", '{"text":"changed"}', marker)).toBe(false);
    expect(await isIngressReplay("other", "slack", "space-1", input.rawBody, marker)).toBe(false);
  });

  it("does not claim to have queued what it could not store", async () => {
    const env = fakeEnv();
    env.CHANNEL_SESSIONS.send = async () => { throw new Error("queue down"); };
    expect(await enqueueIngress(env, input)).toBe(false);
  });
});
