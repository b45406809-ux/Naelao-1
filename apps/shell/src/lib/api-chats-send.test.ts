import { afterEach, describe, expect, it, vi } from "vitest";
import { postUserMessage, sendMessage } from "./api/chats";

// The micro-app tool list needs a built workspace package and plays no part here.
vi.mock("../app-tools", () => ({ activeAppTools: () => null }));

const session = { sessionToken: "nps_x", endUserId: "u1" };
afterEach(() => vi.unstubAllGlobals());

function server(runFails = false) {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init.body)) });
    if (String(url).endsWith("/agent/run")) {
      if (runFails) throw new TypeError("offline");
      return new Response(JSON.stringify({ run_id: "run_1" }), { status: 202 });
    }
    return new Response(JSON.stringify({ id: "msg_server" }), { status: 201 });
  }));
  return calls;
}

describe("11.G14 idempotent send", () => {
  it("uses the caller's key, so a resend carries the same one", async () => {
    const calls = server();
    await sendMessage("s", "c", "hi", session, undefined, undefined, { clientMessageId: "key-1" });
    await postUserMessage("s", "c", "hi", session, "key-1");
    expect(calls.filter((c) => c.url.endsWith("/messages")).map((c) => c.body.client_message_id)).toEqual(["key-1", "key-1"]);
  });
  it("sends the key with the run start, so a resend does not start a second run", async () => {
    const calls = server();
    await sendMessage("s", "c", "hi", session, undefined, undefined, { clientMessageId: "key-1" });
    expect(calls.find((c) => c.url.endsWith("/agent/run"))?.body.client_message_id).toBe("key-1");
  });
  it("reports the saved message and then the run dispatch, in that order", async () => {
    const calls = server(true), seen: string[] = [];
    await expect(sendMessage("s", "c", "hi", session, undefined, undefined, {
      onPosted: (message) => seen.push(`posted:${message.id}:${calls.length}`),
      beforeRun: () => seen.push(`run:${calls.length}`),
    })).rejects.toThrow();
    expect(seen).toEqual(["posted:msg_server:1", "run:1"]);
    // The run start is not replayed here; the outbox sends it again under the same key.
    expect(calls.filter((c) => c.url.endsWith("/agent/run"))).toHaveLength(1);
  });
});
