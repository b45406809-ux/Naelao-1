import { describe, expect, it } from "vitest";
import { postInProjectChat } from "./project-chat-post.js";

function setup(options: { denied?: boolean; botIds?: string[] } = {}) {
  const calls: Array<{ path: string; user: string | null; body: Record<string, any> | null }> = [];
  const run = (project: string) => postInProjectChat({ tenantId: "t", spaceId: "s", userId: "alex", botId: "bot1", project, message: "We ship Friday.", secret: "x",
    spaces: async (request) => {
      const path = new URL(request.url).pathname;
      calls.push({ path, user: request.headers.get("x-naelao-user-id"), body: request.method === "POST" ? await request.json() as Record<string, any> : null });
      if (path.endsWith("/shared-projects")) return Response.json({ data: [{ id: "p1", title: "Launch", status: "active", thread_id: "th", session_id: "se", bot_ids: options.botIds ?? ["bot1"] }] });
      if (path.endsWith("/run-authority")) return options.denied ? Response.json({}, { status: 404 }) : Response.json({ performer: { agent_id: "a1", name: "Bit" } });
      return Response.json({}, { status: 201 });
    } });
  return { run, calls };
}

describe("saying something in a project from another chat", () => {
  it("posts as the bot, records who asked, and writes as the platform", async () => {
    const f = setup();
    expect(await f.run("launch")).toEqual({ ok: true, project: "Launch" });
    expect(f.calls[2]).toMatchObject({ user: null, body: { content: "We ship Friday.", metadata: { bot_name: "Bit", asked_by: "alex" } } });
  });

  it("posts nothing where the bot or the person may not", async () => {
    for (const [f, reason] of [[setup({ botIds: ["other"] }), "project_not_found"], [setup({ denied: true }), "not_allowed_in_that_project"]] as const) {
      expect(await f.run("Launch")).toMatchObject({ ok: false, reason });
      expect(f.calls.some((call) => call.path.endsWith("/messages"))).toBe(false);
    }
  });
});
