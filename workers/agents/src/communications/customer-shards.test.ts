// D12.M3.3: a bot's customer chats are spread over several objects without anything getting lost between them.
import { describe, expect, it } from "vitest";
import { customerChatFetch, customerShard, customerShardCount } from "./customer-shards.js";
import { mintInternalToken, signInternalRequest, verifyInternalRequest } from "@naelao/http";

type Answer = (path: string, method: string) => Response | undefined;
const part = (name: string, seen: string[], answer: Answer = () => undefined) => ({
  async fetch(request: Request) {
    const url = new URL(request.url);
    seen.push(`${name} ${request.method} ${url.pathname}`);
    return answer(url.pathname, request.method) ?? Response.json({ from: name });
  },
});
const ask = (path: string, method = "GET", body?: unknown) =>
  new Request(`http://agent-do${path}`, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
const inbound = (sender: string, extra: Record<string, unknown> = { extensionInstanceId: "i1" }) =>
  ask("/channels/whatsapp/inbound", "POST", { ...extra, raw: { entry: [{ changes: [{ value: { messages: [{ from: sender, id: "m", timestamp: "1", text: { body: "hi" } }] } }] }] } });

describe("customer chat shards", () => {
  it("is off unless a sensible number is set", () => {
    expect([undefined, "", "1", "x", "2.5"].map(customerShardCount)).toEqual([0, 0, 0, 0, 0]);
    expect([customerShardCount("16"), customerShardCount("99")]).toEqual([16, 16]);
  });

  it("sends each customer to the same part every time, and owner and member messages to the bot", async () => {
    const seen: string[] = [], shards = [0, 1, 2, 3].map((i) => part(`s${i}`, seen));
    const bot = part("bot", seen);
    for (const sender of ["15550001", "15550001", "15550002"]) await customerChatFetch(inbound(sender), bot, shards);
    expect(seen.map((line) => line.split(" ")[0])).toEqual([`s${customerShard("15550001", 4)}`, `s${customerShard("15550001", 4)}`, `s${customerShard("15550002", 4)}`]);
    seen.length = 0;
    await customerChatFetch(inbound("15550001", {}), bot, shards);
    await customerChatFetch(inbound("15550001", { extensionInstanceId: "i1", memberUserId: "u1" }), bot, shards);
    expect(seen.map((line) => line.split(" ")[0])).toEqual(["bot", "bot"]);
    const spread = new Set(Array.from({ length: 1_000 }, (_, i) => customerShard(`1555${i}`, 16)));
    expect(spread.size).toBe(16);
  });

  it("joins the inbox newest first, pages it, and finds the part that holds one chat", async () => {
    const seen: string[] = [];
    const events = (name: string, times: number[]): Answer => (path) => path.endsWith("/inbox")
      ? Response.json({ events: times.map((t) => ({ event_id: `${name}-${t}`, created_at: t })), next_before: null, next_before_id: null }) : undefined;
    const bot = part("bot", seen, (path, method) => events("bot", [1])(path, method) ?? (path.endsWith("/reply") ? Response.json({}, { status: 404 }) : undefined));
    const shards = [
      part("s0", seen, (path, method) => events("s0", [5, 2])(path, method) ?? (path.endsWith("/reply") ? Response.json({}, { status: 404 }) : undefined)),
      part("s1", seen, (path, method) => events("s1", [4])(path, method) ?? (path.endsWith("/reply") ? Response.json({ status: "sent" }) : undefined)),
    ];
    const page = await (await customerChatFetch(ask("/channels/extensions/inbox?limit=3"), bot, shards)).json();
    expect(page).toEqual({ events: [{ event_id: "s0-5", created_at: 5 }, { event_id: "s1-4", created_at: 4 }, { event_id: "s0-2", created_at: 2 }], next_before: 2, next_before_id: "s0-2" });
    seen.length = 0;
    const reply = await customerChatFetch(ask("/channels/extensions/inbox/reply", "POST", { event_id: "s1-4", text: "ok" }), bot, shards);
    expect(await reply.json()).toEqual({ status: "sent" });
    expect(seen).toEqual(["s0 POST /channels/extensions/inbox/reply", "s1 POST /channels/extensions/inbox/reply"]);
  });

  it("reaches every part to drain, clear and count, and reports a part that failed", async () => {
    const seen: string[] = [];
    const state = (count: number, expiry: number | null): Answer => () => Response.json({ activeConversations: count, nextExpiryAt: expiry });
    const bot = part("bot", seen, state(1, null)), shards = [part("s0", seen, state(2, 90)), part("s1", seen, state(3, 40))];
    expect(await (await customerChatFetch(ask("/channels/extensions/session-state?project_id=p", "GET"), bot, shards)).json()).toEqual({ activeConversations: 6, nextExpiryAt: 40 });
    seen.length = 0;
    await customerChatFetch(ask("/channels/heartbeat", "POST", { spaceId: "s" }), bot, shards);
    expect(seen.length).toBe(3);
    const broken = part("s1", seen, () => Response.json({ error_code: "down" }, { status: 503 }));
    expect((await customerChatFetch(ask("/channels/extensions/session-state", "DELETE"), bot, [shards[0]!, broken])).status).toBe(503);
  });

  it("shows a website visitor the messages from before and after the split", async () => {
    const list = (at: number, held: boolean): Answer => () => Response.json({ held, messages: [{ id: `m${at}`, created_at: at }] });
    const shown = await (await customerChatFetch(ask("/channels/website/messages?visitor=v1&after=0"), part("bot", [], list(1, false)), [part("s0", [], list(2, true))])).json();
    expect(shown).toEqual({ held: true, messages: [{ id: "m1", created_at: 1 }, { id: "m2", created_at: 2 }] });
  });

  it("signs the request afresh for each part, so a single-use token is never sent twice", async () => {
    const secret = "shard-test-secret", tokens: string[] = [], checks: boolean[] = [];
    const signed = (name: string, status = 200) => ({
      async fetch(request: Request) {
        tokens.push(request.headers.get("x-naelao-internal-token")!);
        checks.push(await verifyInternalRequest(request, "t1", secret));
        return Response.json({ from: name }, { status });
      },
    });
    const replay = await signInternalRequest(new Request("http://agent-do/channel-extension-replay", { method: "POST",
      headers: { "content-type": "application/json", "x-naelao-tenant-id": "t1", "x-naelao-internal-token": await mintInternalToken(secret, "t1") },
      body: JSON.stringify({ eventId: "e" }) }), secret);
    await customerChatFetch(replay, signed("bot"), [signed("s0", 404), signed("s1", 404)], secret);
    expect(checks).toEqual([true, true, true]);
    expect(new Set(tokens).size).toBe(3);
  });
});
