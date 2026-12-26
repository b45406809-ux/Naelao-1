import { describe, expect, it } from "vitest";
import { projectReplySlot } from "./project-reply-slot.js";

function fakeSlots() {
  const held = new Set<string>();
  const stub = { fetch: async (request: Request) => {
    const body = await request.json() as { holder_id: string; limit: number };
    if (request.url.endsWith("/release")) { held.delete(body.holder_id); return Response.json({}); }
    const granted = held.size < body.limit;
    if (granted) held.add(body.holder_id);
    return Response.json({ granted, active: held.size });
  } };
  return { idFromName: (name: string) => name, get: () => stub } as unknown as DurableObjectNamespace;
}

describe("replies running at once in a Space", () => {
  it("makes the one over the limit wait until a slot is given back", async () => {
    const slot = projectReplySlot(fakeSlots(), "s1", "2");
    const first = await slot();
    expect(await slot()).not.toBeNull();
    expect(await slot()).toBeNull();
    await first!();
    expect(await slot()).not.toBeNull();
  });
});
