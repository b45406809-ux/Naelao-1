import { describe, it, expect } from "vitest";

function fetcherOf(handler: (req: Request) => Promise<Response> | Response): Fetcher {
  return { fetch: async (input: string | Request, init?: RequestInit) => {
    const req = typeof input === "string" ? new Request(input, init) : input;
    return handler(req);
  } } as unknown as Fetcher;
}

describe("mention-run in a group thread", () => {
  it("restricts to members, replies from all members sequentially when none mentioned", async () => {
    const { app } = await import("./index.js");
    const { mintInternalToken } = await import("@naelao/http");
    const order: string[] = [];
    const runProjects: unknown[] = [];
    const posted: string[] = [];
    let modernGroup = false;
    let crowdedGroup = false;
    let rejectReplyAppend = false;
    let mentionAllowedBotIds: string[] | null = null;
    let nestedMode = false;
    let chainFanoutMode = false;
    let nestedTargetMention = "@m1 continue";
    let nestedFollowupMention = "@m3 third";
    const nestedSources: string[] = [];
    const runUsers: string[] = [];
    const chainTokens: string[] = [];
    let running = 0;
    let maxRunning = 0;
    const paths: string[] = [];
    const spaces = fetcherOf(async (req) => {
      const url = new URL(req.url);
      paths.push(url.pathname);
      if (url.pathname.endsWith("/mention-targets")) {
        const body = await req.clone().json() as { actor_user_id?: string; source_bot_id?: string };
        if (body.source_bot_id) nestedSources.push(body.source_bot_id);
        return Response.json({ allowed_bot_ids: mentionAllowedBotIds ?? ["pA", "pB", "pC", "pD", "pE"] });
      }
      if (url.pathname.endsWith("/sessions/sess-1/compact-scope")) return Response.json({
        owned_by_caller: true, project_id: "pB", thread_id: "t1", private_scratchpad: false,
      });
      if (url.pathname.endsWith("/threads/t1")) return Response.json(modernGroup
        ? { space_id: "space-1", project_id: "pB", group_project_ids: null, group_host_bot_id: "pB",
            bot_group_members: crowdedGroup
              ? [{ bot_id: "pB", bot_name: "Beta Project", agent_id: "m2", status: "accepted", role: "host" },
                { bot_id: "pA", bot_name: "Alpha Project", agent_id: "m1", status: "accepted", role: "guest" },
                { bot_id: "pC", bot_name: "Gamma Project", agent_id: "m3", status: "accepted", role: "guest" },
                { bot_id: "pD", bot_name: "Delta Project", agent_id: "m4", status: "accepted", role: "guest" },
                { bot_id: "pE", bot_name: "Epsilon Project", agent_id: "m5", status: "accepted", role: "guest" }]
              : [{ bot_id: "pB", bot_name: "Beta Project", agent_id: "m2", status: "accepted", role: "host" },
                { bot_id: "pA", bot_name: "Alpha Project", agent_id: "m1", status: "accepted", role: "guest" }] }
        : { space_id: "space-1", project_id: "pB", group_project_ids: ["pB", "pA"] });
      if (url.pathname.endsWith("/projects/pA")) return Response.json({ name: "Alpha Project", default_agent_id: "m1" });
      if (url.pathname.endsWith("/projects/pB")) return Response.json({ name: "Beta Project", default_agent_id: "m2" });
      if (url.pathname.endsWith("/agent-definitions")) return Response.json({ data: [{ id: "m1", name: "Alpha" }, { id: "m2", name: "Beta" }, { id: "m3", name: "Gamma" }] });
      if (url.pathname.endsWith("/messages")) {
        if (rejectReplyAppend) return new Response(null, { status: 503 });
        posted.push(JSON.parse(await req.text()).agent_id);
        return Response.json({});
      }
      return new Response(null, { status: 404 });
    });
    const platformDb = { prepare: (sql: string) => ({ bind: () => ({ first: async () => (sql.includes("FROM spaces") ? { id: "space-1", tenant_id: "tenant-1", status: "active" } : null) }) }) };
    const env = {
      PLATFORM_SECRET: "s", SPACES_WORKER: spaces, PLATFORM_DB: platformDb, DB: platformDb,
    };
    const exec = { waitUntil() {}, passThroughOnException() {} };
    // Intercept the in-process /agent/run dispatch
    const origRequest = app.request.bind(app);
    const spy = (app as unknown as { request: unknown });
    (spy as { request: unknown }).request = async (path: string, init: RequestInit, ...rest: unknown[]) => {
      if (String(path).endsWith("/agent/run")) {
        const parsed = JSON.parse(String(init.body)); const id = parsed.agent_definition_id as string; runProjects.push(parsed.project_id);
        chainTokens.push(new Headers(init.headers).get("x-naelao-group-mention-dispatch") ?? "");
        runUsers.push(new Headers(init.headers).get("x-naelao-user-id") ?? "");
        running++; maxRunning = Math.max(maxRunning, running);
        await new Promise((r) => setTimeout(r, 5));
        order.push(id); running--;
        return Response.json({ finalAnswer: nestedMode ? (id === "m2" ? nestedTargetMention : nestedFollowupMention)
          : chainFanoutMode ? "@m1 continue" : `reply ${id}` });
      }
      return (origRequest as (...a: unknown[]) => Promise<Response>)(path, init, ...rest);
    };
    try {
      const post = async (text: string) => {
        const token = await mintInternalToken("s", "tenant-1");
        return origRequest("/spaces/space-1/sessions/sess-1/agent/mention-run", {
          method: "POST",
          headers: { "content-type": "application/json", "x-naelao-tenant-id": "tenant-1", "x-naelao-user-id": "owner-pB", "x-naelao-role": "product_end_user", "x-naelao-internal-token": token },
          body: JSON.stringify({ text, project_id: "pA", thread_id: "t1" }),
        }, env as never, exec as never);
      };
      const all = await post("hello everyone");
      const allBody = await all.json() as { dispatched: Array<{ agent_id: string }> };
      expect(allBody.dispatched.map((d) => d.agent_id)).toEqual(["m2", "m1"]);
      expect(order).toEqual(["m2", "m1"]);
      expect(runProjects).toEqual(["pB", "pA"]);
      expect(maxRunning).toBe(1);
      order.length = 0;
      const one = await post("@Alpha please");
      const oneBody = await one.json() as { dispatched: Array<{ agent_id: string }>; mentioned_count: number };
      expect(oneBody.dispatched.map((d) => d.agent_id)).toEqual(["m1"]);
      expect(oneBody.mentioned_count).toBe(1);
      const byProject = await post("@Beta-Project go");
      expect(((await byProject.json()) as { dispatched: Array<{ agent_id: string }> }).dispatched.map((d) => d.agent_id)).toEqual(["m2"]);
      order.length = 0;
      const outsider = await post("@Nobody please");
      expect(((await outsider.json()) as { dispatched: unknown[] }).dispatched).toHaveLength(2);
      modernGroup = true;
      runProjects.length = 0;
      paths.length = 0;
      const modern = await post("@m2 please");
      // D04.W11 / D04.M3.6: the roster arrives with the thread read; no per-member lookups.
      expect(paths.filter((path) => path.endsWith("/threads/t1"))).toHaveLength(1);
      expect(paths.filter((path) => /\/projects\/p[A-E]$|agent-definitions$/.test(path))).toEqual([]);
      expect(((await modern.json()) as { dispatched: Array<{ agent_id: string }> }).dispatched.map((d) => d.agent_id)).toEqual(["m2"]);
      expect(runProjects).toEqual(["pB"]);
      posted.length = 0;
      const named = await post("@Beta Project please");
      expect(await named.json()).toMatchObject({ dispatched: [{ agent_id: "m2", final_answer: "reply m2" }], mentioned_count: 1 });
      expect(posted).toEqual(["m2"]);
      rejectReplyAppend = true;
      const failedAppend = await post("@Beta Project please");
      expect(await failedAppend.json()).toMatchObject({ dispatched: [
        { agent_id: "m2", final_answer: null, error: "group_reply_persistence_failed", status: 503 },
      ] });
      expect(posted).toEqual(["m2"]);
      rejectReplyAppend = false;
      mentionAllowedBotIds = ["pA"];
      const refusedByOwner = await post("@m2 please");
      expect(((await refusedByOwner.json()) as { dispatched: unknown[] }).dispatched).toEqual([]);
      mentionAllowedBotIds = null;
      crowdedGroup = true;
      const capped = await post("hello everyone");
      expect(((await capped.json()) as { dispatched: Array<{ agent_id: string }> }).dispatched.map((d) => d.agent_id))
        .toEqual(["m2", "m1", "m3", "m4", "m5"]);
      nestedMode = true;
      modernGroup = true;
      crowdedGroup = false;
      runProjects.length = 0;
      runUsers.length = 0;
      nestedSources.length = 0;
      const chain = await post("@m2 start the handoff");
      const chainBody = await chain.json() as { dispatched: Array<{ agent_id: string }> };
      expect(chainBody.dispatched.map((item) => item.agent_id)).toEqual(["m2", "m1"]);
      expect(nestedSources).toEqual(["pB"]);
      expect(runProjects).toEqual(["pB", "pA"]);
      expect(runUsers).toEqual(["owner-pB", "owner-pB"]);
      nestedFollowupMention = "@m3 one more nested hop";
      runProjects.length = 0;
      const depthLimited = await post("@m2 start a deeper handoff");
      expect(((await depthLimited.json()) as { dispatched: Array<{ agent_id: string }> }).dispatched.map((item) => item.agent_id))
        .toEqual(["m2", "m1"]);
      expect(runProjects).toEqual(["pB", "pA"]);
      nestedTargetMention = "@m1 continue";
      nestedFollowupMention = "@m2 cycle";
      runProjects.length = 0;
      chainTokens.length = 0;
      const cycle = await post("@m2 start the handoff");
      expect(((await cycle.json()) as { dispatched: Array<{ agent_id: string }> }).dispatched.map((item) => item.agent_id))
        .toEqual(["m2", "m1", "m2"]);
      expect(runProjects).toEqual(["pB", "pA", "pB"]);
      expect(chainTokens.map(token => {
        const match = token.match(/^t=\d{13},c=([^,]+),d=(\d),r=(\d+),o=([^,]+),v1=[0-9a-f]{64}$/);
        return match ? { chainId: match[1], depth: Number(match[2]), replyCount: Number(match[3]), originator: decodeURIComponent(match[4]!) } : null;
      })).toEqual([
        { chainId: expect.any(String), depth: 1, replyCount: 1, originator: "owner-pB" },
        { chainId: expect.any(String), depth: 2, replyCount: 2, originator: "owner-pB" },
        { chainId: expect.any(String), depth: 3, replyCount: 3, originator: "owner-pB" },
      ]);
      expect(new Set(chainTokens.map(token => token.match(/,c=([^,]+)/)?.[1])).size).toBe(1);
      mentionAllowedBotIds = ["pB"];
      runProjects.length = 0;
      nestedSources.length = 0;
      const policyDenied = await post("@m2 start the handoff");
      expect(((await policyDenied.json()) as { dispatched: Array<{ agent_id: string }> }).dispatched.map((item) => item.agent_id))
        .toEqual(["m2"]);
      expect(nestedSources).toEqual(["pB"]);
      expect(runProjects).toEqual(["pB"]);
      mentionAllowedBotIds = null;
      crowdedGroup = true;
      nestedTargetMention = "@m5 within cap";
      nestedFollowupMention = "no further handoff";
      nestedSources.length = 0;
      runProjects.length = 0;
      const fanout = await post("hello everyone");
      expect(((await fanout.json()) as { dispatched: Array<{ agent_id: string }> }).dispatched.map((item) => item.agent_id))
        .toEqual(["m2", "m1", "m3", "m4", "m5", "m5"]);
      expect(runProjects).toEqual(["pB", "pA", "pC", "pD", "pE", "pE"]);
      expect(nestedSources).toEqual(["pB"]);
      nestedMode = false;
      chainFanoutMode = true;
      runProjects.length = 0;
      const cappedChain = await post("hello everyone");
      expect(await cappedChain.json()).toMatchObject({ reply_count: 10, chain_limit_reached: true, message: "chain limit reached",
        originator_user_id: "owner-pB" });
      expect(runProjects).toHaveLength(10);
    } finally {
      (spy as { request: unknown }).request = origRequest;
    }
  }, 30000);
});
