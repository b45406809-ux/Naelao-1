import { describe, expect, it } from "vitest";
import { conversation } from "./conversation.js";

function context(session: Record<string, unknown> | null) {
  return { env: {
    spaceId: "space-1", tenantId: "tenant-1", userId: "me", platformSecret: "secret",
    spacesWorker: { fetch: async (request: Request) => {
      if (!session) return new Response("{}", { status: 404 });
      return new URL(request.url).pathname.endsWith("/messages")
        ? Response.json({ data: [{ id: "m1", role: "assistant", content: "Report built." }] })
        : Response.json(session);
    } },
  } } as never;
}
const read = (session: Record<string, unknown> | null) => conversation.operations["conversation.read"]!({ session_id: "s-1" }, context(session));

describe("conversation.read", () => {
  it("reads the person's own session and a heartbeat run", async () => {
    for (const session of [{ end_user_id: "me" }, { end_user_id: null, metadata: '{"session_kind":"heartbeat"}' }])
      expect(await read(session)).toMatchObject({ ok: true, messages: [{ role: "assistant", content: "Report built." }] });
  });

  it("refuses another person's session, an ownerless one and one that does not exist", async () => {
    for (const session of [{ end_user_id: "them" }, { end_user_id: null, metadata: "{}" }, { end_user_id: "them", metadata: '{"session_kind":"heartbeat"}' }, null])
      expect(await read(session)).toEqual({ ok: false, reason: "No session of yours has that id." });
  });
});
