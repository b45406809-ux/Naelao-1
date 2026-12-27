/**
 * NMB-4 through the path a chat turn takes: the Space memory store, the recall client and the real decision model.
 * Runs only with NMB4_MODEL=1 and OPENROUTER_API_KEY: paid decision calls.
 */
import { SystemOneDecisionClient } from "@naelao/agent-sdk";
import { expect, it } from "vitest";
import { buildProjectMemoryStore } from "../../../workers/agents/src/script-engine/project-memory-client.js";
import { SpaceDO } from "../../../workers/spaces/src/do/SpaceDO.js";
import { FRESH, HELD_OUT, PLANTED, UNANSWERED } from "../../fixtures/nmb4-facts.js";
import { createDOStorage } from "../helpers/sqlite-do-shim.js";

it.skipIf(process.env["NMB4_MODEL"] !== "1")("finds a year-old fact asked for in other words", async () => {
  const storage = createDOStorage();
  const space = new SpaceDO({ storage } as never, { PLATFORM_SECRET: "nmb4" } as never);
  await space.fetch(new Request("http://space/"));
  storage.sql.exec("INSERT INTO spaces(id,name,space_type,depth) VALUES('space','Bakery','business',0)");
  storage.sql.exec("INSERT INTO projects(id,space_id,name) VALUES('p','space','Bakery')");
  let calls = 0, failures = 0;
  const jev = new SystemOneDecisionClient({ apiKey: process.env["OPENROUTER_API_KEY"], timeoutMs: 20_000, fetch: async (input, init) => {
    calls++;
    const response = await globalThis.fetch(input, init);
    if (!response.ok) failures++;
    return response;
  } });
  // The picks of the decision calls behind each question, to draw precision and recall at every cut-off.
  let picks: Array<{ text: string; confidence: number }> = [];
  const asked: Array<{ answer: string | null; best?: { text: string; confidence: number } | undefined }> = [];
  const choice = jev.choice.bind(jev);
  jev.choice = (async (input: Parameters<typeof choice>[0]) => {
    const decision = await choice(input);
    const text = (input.criteria as Record<string, string>)[decision.value as string];
    if (decision.value !== "none" && text) picks.push({ text, confidence: decision.confidence ?? 0 });
    return decision;
  }) as typeof jev.choice;
  const recall = async (question: string, answer: string | null) => {
    picks = [];
    const rows = (await store.recall({ text: question, limit: 8 } as never)) as Array<{ attribute?: string; entity?: string; text: string }>;
    if (picks.length || !rows.some((row) => row.entity)) asked.push({ answer, best: picks.sort((a, b) => b.confidence - a.confidence)[0] });
    return rows;
  };
  const store = buildProjectMemoryStore({
    spacesWorker: { fetch: async (request: Request) => {
      const url = new URL(request.url);
      const path = url.pathname.replace("/spaces/space", "") + url.search;
      return space.fetch(new Request(`http://space${path}`, { method: request.method, headers: request.headers, ...(request.method === "GET" ? {} : { body: await request.text() }) }));
    } } as never,
    platformSecret: "nmb4", spaceId: "space", tenantId: "tenant", projectId: "p",
    mintInternalToken: async () => "token", fastDecision: jev,
  });
  const remember = (entity: string, relation: string, attribute: string) => store.remember({ entity, relation, attribute, text: `${entity} ${relation} ${attribute}` } as never);
  for (let month = 0; month < 12; month++) {
    for (let n = 0; n < 40; n++) await remember(`order ${month}-${n}`, "was for", `${n + 2} loaves on day ${n % 28 + 1}`);
    const planted = PLANTED[month]!;
    await remember(planted[0], planted[1], planted[2]);
  }
  const ask = async (questions: string[]) => {
    const missed: string[] = [];
    let wrong = 0;
    for (const [index, question] of questions.entries()) {
      const rows = await recall(question, PLANTED[index]![2]);
      if (!rows.some((row) => row.attribute === PLANTED[index]![2])) missed.push(`${PLANTED[index]![0]} (month ${index + 1})`);
      wrong += rows.filter((row) => row.entity && row.entity !== PLANTED[index]![0]).length;
    }
    return { found: questions.length - missed.length, missed, wrong };
  };
  const tuned = await ask(PLANTED.map((planted) => planted[4]));
  const heldOut = await ask(HELD_OUT);
  const fresh = await ask(FRESH);
  // Facts returned for a question nothing answers.
  const made_up: string[] = [];
  for (const question of UNANSWERED) for (const row of await recall(question, null)) if (row.entity) made_up.push(`${question} -> ${row.text}`);
  console.log(JSON.stringify({ bench: "NMB-4 model", tuned, held_out: heldOut, fresh, made_up, calls, failures }));
  const answerable = asked.filter((item) => item.answer !== null).length;
  console.log(JSON.stringify({ bench: "NMB-4 pick curve", questions: asked.length, answerable, curve: [0, 0.3, 0.5, 0.7, 0.8, 0.9, 0.95, 0.99].map((cut) => {
    const returned = asked.filter((item) => item.best && item.best.confidence >= cut);
    const right = returned.filter((item) => item.answer !== null && item.best!.text.includes(item.answer)).length;
    return { cut, returned: returned.length, precision: returned.length ? +(right / returned.length).toFixed(3) : 1, recall: +(right / answerable).toFixed(3) };
  }) }));
  expect(calls).toBeGreaterThan(0);
}, 900_000);
