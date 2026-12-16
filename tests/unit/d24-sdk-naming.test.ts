import { describe, expect, expectTypeOf, it, vi, afterEach } from "vitest";
import { createClient, type Bot, type Chat, type NaelaoClient } from "@naelao/client-sdk";

// D24.M1.4 naming: public resources are `bots` (projects) and `chats` (threads). Type-level checks are
// compile-time; the runtime checks pin the surface so a rename fails here.

describe("client SDK naming (D24-03)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("exposes bots and chats as the public resources, not project or thread names", () => {
    const client = createClient({ baseUrl: "https://api.example.test", jwt: "t" });
    expect(client.bots).toBeDefined();
    expect(client.chats).toBeDefined();
    for (const legacy of ["projects", "threads"]) expect(legacy in client).toBe(false);
  });

  it("types bot and chat results with their public ids and kept compatibility aliases", () => {
    expectTypeOf<Bot["id"]>().toEqualTypeOf<string>();
    expectTypeOf<Chat["id"]>().toEqualTypeOf<string>();
    expectTypeOf<Chat["thread_id"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<Bot["project_id"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<NaelaoClient["bots"]["get"]>().returns.resolves.toMatchTypeOf<{ data: Bot } | { error: unknown; status: number }>();
    expectTypeOf<NaelaoClient["chats"]["get"]>().parameter(2).toEqualTypeOf<string>();
  });

  it("keeps Space and session methods that the run lifecycle still uses", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: { id: "session-1", space_id: "space-1", status: "active", created_at: "now" } })));
    const result = await createClient({ baseUrl: "https://api.example.test", jwt: "t" }).sessions.create("space-1");
    expect(result).toMatchObject({ data: { id: "session-1" } });
  });
});
