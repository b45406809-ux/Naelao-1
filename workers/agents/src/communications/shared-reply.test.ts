import { describe, expect, it } from "vitest";
import { replyInSharedProject, type SharedReplyPorts } from "./shared-reply.js";

// P24.07: membership is decided first; the run is dispatched as the bot, for this chat only, paid by the asker.
function setup(options: { denied?: boolean; refused?: number; slot?: SharedReplyPorts["slot"] } = {}) {
  const runs: Array<{ session: string; agent: string; role: string | null; user: string | null; body: Record<string, any> }> = [];
  const messages = [{ id: "m1", role: "user", content: "When?", author_id: "alex" }, { id: "m2", role: "assistant", content: "Soon." }];
  const ports: SharedReplyPorts = {
    secret: "test", ...(options.slot ? { slot: options.slot } : {}), model: { id: "m", model: "openrouter/z-ai/glm-5.3-flash", payer: "platform" } as never,
    spaces: async (request) => options.denied ? Response.json({ error_code: "not_found" }, { status: 404 })
      : request.url.includes("/messages") ? Response.json({ data: messages })
      : Response.json({ session_id: "s1", preset: "shared_files", target: null, performer: { acting_bot_id: "bot1", agent_id: "a1", bot_owner_id: "bob", name: "Bit" } }),
    agent: async (session, agent, request) => {
      runs.push({ session, agent, role: request.headers.get("x-naelao-role"), user: request.headers.get("x-naelao-user-id"), body: await request.json() as Record<string, any> });
      return options.refused ? Response.json({ error_code: "quota_exceeded" }, { status: options.refused }) : Response.json({ result: { output: "Friday." } });
    },
  };
  const stop = (userId: string) => replyInSharedProject(ports, { tenantId: "t", spaceId: "sp", projectId: "p", userId, callerRole: "product_end_user", threadId: "th", text: "When?", stop: true });
  const stopped: string[] = [];
  const run = ports.agent;
  ports.agent = async (session, agent, request) => request.url.endsWith("/cancel") ? (stopped.push(new URL(request.url).pathname), Response.json({})) : run(session, agent, request);
  const ask = () => replyInSharedProject(ports, { tenantId: "t", spaceId: "sp", projectId: "p", userId: "alex", callerRole: "product_end_user", threadId: "th", text: "When?" });
  return { ask, stop, stopped, runs };
}

describe("a bot's reply in a shared Project", () => {
  it("runs the chosen bot in the shared chat on behalf of the asker", async () => {
    const f = setup();
    expect(await f.ask()).toMatchObject({ status: 201, body: { bot_id: "bot1", text: "Friday." } });
    expect(f.runs[0]).toMatchObject({ session: "s1", agent: "a1", user: "alex", role: "product_end_user",
      body: { projectId: "bot1", sessionId: "s1", userId: "alex", sharedProject: { project_id: "p", thread_id: "th" } } });
  });

  it("runs nothing while every slot is taken, and gives its slot back after", async () => {
    let free = false, held = 0;
    const f = setup({ slot: async () => free ? (held++, async () => { held--; }) : null });
    expect(await f.ask()).toEqual({ status: 202, body: { queued: true } });
    expect(f.runs).toEqual([]);
    free = true;
    expect((await f.ask()).status).toBe(201);
    expect(held).toBe(0);
  });

  it("runs nothing for someone who is not a member, and passes a plan refusal on", async () => {
    const outsider = setup({ denied: true });
    expect((await outsider.ask()).status).toBe(404);
    expect(outsider.runs).toEqual([]);
    expect(await setup({ refused: 402 }).ask()).toMatchObject({ status: 402, body: { error_code: "quota_exceeded" } });
  });

  it("makes one run per asked message, named after the shared Project", async () => {
    const f = setup();
    await f.ask(); await f.ask();
    expect(f.runs.map((run) => run.body.runId)).toEqual(["shp:p:m1:bot1", "shp:p:m1:bot1"]);
  });

  it("stops the reply to the asker's own message, and nobody else's", async () => {
    const f = setup();
    await f.ask();
    expect((await f.stop("sam")).status).toBe(404);
    expect(f.stopped).toEqual([]);
    expect(await f.stop("alex")).toMatchObject({ status: 200, body: { stopped: true } });
    expect(f.stopped).toEqual([`/runs/${f.runs[0]!.body.runId}/cancel`]);
    expect(f.runs).toHaveLength(1);
  });

  it("answers five Projects at once: none waits for another, and each is its own chat and run", async () => {
    let waiting = 0, open = () => {};
    const gate = new Promise<void>((resolve) => { open = resolve; });
    const runs: Array<{ session: string; run: string }> = [];
    const ask = (project: string) => replyInSharedProject({
      secret: "test", model: { id: "m", model: "openrouter/z-ai/glm-5.3-flash", payer: "platform" } as never,
      spaces: async (request) => request.url.includes("/messages") ? Response.json({ data: [{ id: `ask-${project}`, role: "user", content: "When?", author_id: "alex" }] })
        : Response.json({ session_id: `chat-${project}`, preset: "read_only", target: null, performer: { acting_bot_id: "bot1", agent_id: "a1", bot_owner_id: "alex", name: "Bit" } }),
      agent: async (session, _agent, request) => {
        runs.push({ session, run: ((await request.json()) as { runId: string }).runId });
        if (++waiting === 5) open();
        await gate; // released only once all five are running
        return Response.json({ result: { output: project } });
      },
    }, { tenantId: "t", spaceId: "sp", projectId: project, userId: "alex", callerRole: "product_end_user", threadId: `th-${project}`, text: "When?" });
    const answers = await Promise.all(["A", "B", "C", "D", "E"].map(ask));
    expect(answers.map((answer) => answer.body.text)).toEqual(["A", "B", "C", "D", "E"]);
    expect(new Set(runs.map((run) => run.session)).size).toBe(5);
    expect(new Set(runs.map((run) => run.run)).size).toBe(5);
  });
});
