// seedSpaceBot — every Space gets its Space bot (role='space' project) through the spaces
// worker's idempotent POST /spaces/:id/space-bot. Best-effort: failures return undefined.

import { describe, it, expect } from "vitest";
import { seedSpaceBot } from "../../workers/agents/src/launchpad/bootstrap.js";

describe("seedSpaceBot", () => {
  it("posts to the ensure route and returns the project id", async () => {
    const calls: string[] = [];
    const id = await seedSpaceBot({ async postToSpaces(path) { calls.push(path); return Response.json({ id: "bot-1" }); } }, "s1");
    expect(id).toBe("bot-1");
    expect(calls).toEqual(["/spaces/s1/space-bot"]);
  });

  it("returns undefined on failure instead of throwing", async () => {
    expect(await seedSpaceBot({ async postToSpaces() { return new Response("", { status: 503 }); } }, "s1")).toBeUndefined();
    expect(await seedSpaceBot({ async postToSpaces() { throw new Error("down"); } }, "s1")).toBeUndefined();
  });
});
