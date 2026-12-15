import assert from "node:assert/strict";
import test from "node:test";
import { runCli, createPublicApiClient, resolveApiBaseUrl, seedFreshSpace, seedPrivateBot, seedOwnerChat, seedFreshBotAndOwnerChat, seedPublicFile, seedDisabledSchedule, unseedFreshSpace } from "./seed-public-api.mjs";

test("public seed API only accepts staging or loopback targets", () => {
  assert.equal(resolveApiBaseUrl(undefined), "http://127.0.0.1:8787");
  assert.equal(resolveApiBaseUrl("https://api.staging.naelao.com"), "https://api.staging.naelao.com");
  assert.equal(resolveApiBaseUrl("https://naelao-router-staging.crzzphillip.workers.dev"), "https://naelao-router-staging.crzzphillip.workers.dev");
  assert.throws(() => resolveApiBaseUrl("https://naelao-router.crzzphillip.workers.dev"), /qa_seed_api_host_not_allowed/);
  assert.throws(() => resolveApiBaseUrl("http://naelao-router-staging.crzzphillip.workers.dev"), /qa_seed_api_host_not_allowed/);
  for (const url of ["https://api.naelao.com", "https://attacker.example", "http://api.staging.naelao.com", "https://api.staging.naelao.com/path"]) {
    assert.throws(() => resolveApiBaseUrl(url), /qa_seed_api_host_not_allowed/);
  }
});

test("fresh Space seed is idempotent by stable batch name", async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith("/end-users/login")) return Response.json({ end_user_id: "user-1", session_token: "nps_test" });
    if (String(url).endsWith("/my-spaces")) return Response.json({ data: [{ id: "space-1", name: "NAELAO QA batch-1", space_status: "active" }] });
    throw new Error("unexpected request");
  };
  const client = createPublicApiClient({ baseUrl: "http://127.0.0.1:8787", productId: "product-1", fetcher });
  await client.login("qa@example.test", "secret");
  const seeded = await seedFreshSpace({ client, batchId: "batch-1" });
  assert.equal(seeded.created, false);
  assert.equal(seeded.space.id, "space-1");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.headers.get("authorization"), null);
  assert.equal(calls[1].init.headers.get("authorization"), "Bearer nps_test");
});

test("lost create response is reconciled without replaying the POST", async () => {
  const calls = [];
  const client = {
    async listSpaces() {
      calls.push("list");
      return calls.length === 1 ? [] : [{ id: "space-2", name: "NAELAO QA batch-2", space_status: "active" }];
    },
    async createSpace() { calls.push("create"); throw new Error("qa_seed_request_outcome_unknown"); },
  };
  const result = await seedFreshSpace({ client, batchId: "batch-2" });
  assert.equal(result.reconciled, true);
  assert.deepEqual(calls, ["list", "create", "list"]);
});

test("unseed deletes only the exact batch-labelled Space", async () => {
  const deleted = [];
  const client = {
    async listSpaces() { return [{ id: "space-3", name: "NAELAO QA batch-3", space_status: "active" }, { id: "real", name: "Customer Space" }]; },
    async deleteSpace(id) { deleted.push(id); },
  };
  const result = await unseedFreshSpace({ client, batchId: "batch-3" });
  assert.deepEqual(result, { deleted: true, spaceId: "space-3" });
  assert.deepEqual(deleted, ["space-3"]);
});

test("Space cleanup uses the root public Space route and never follows redirects", async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith("/end-users/login")) return Response.json({ end_user_id: "user-4", session_token: "nps_test" });
    return Response.json({ deleted: true });
  };
  const client = createPublicApiClient({ baseUrl: "http://127.0.0.1:8787", productId: "product-4", fetcher });
  await client.login("qa@example.test", "secret");
  await client.deleteSpace("space-4");
  assert.equal(new URL(calls[1].url).pathname, "/v1/spaces/space-4");
  assert.equal(calls[1].init.method, "DELETE");
  assert.equal(calls[1].init.redirect, "error");
});

test("private Bot and owner chat seed idempotently with explicit private scope", async () => {
  const calls = [];
  const client = {
    async listProjects() { calls.push("list-bots"); return [{ id: "bot-1", name: "NAELAO QA batch-7 Bot", visibility: "private" }]; },
    async createBot() { throw new Error("must not create existing bot"); },
    async listOwnerChats() { calls.push("list-chats"); return [{ id: "chat-1", title: "NAELAO QA batch-7 Owner Chat", thread_tier: "tier_4_scratchpad", thread_kind: "primary" }]; },
    async createOwnerChat() { throw new Error("must not create existing chat"); },
  };
  const seeded = await seedFreshBotAndOwnerChat({ client, space: { id: "space-7" }, batchId: "batch-7" });
  assert.equal(seeded.botCreated, false);
  assert.equal(seeded.chatCreated, false);
  assert.equal(seeded.bot.id, "bot-1");
  assert.equal(seeded.chat.id, "chat-1");
  assert.deepEqual(calls, ["list-bots", "list-chats"]);
});

test("uncertain Bot creation reconciles by batch name without replay", async () => {
  let lists = 0;
  let creates = 0;
  const client = {
    async listProjects() { lists += 1; return lists === 1 ? [] : [{ id: "bot-8", name: "NAELAO QA batch-8 Bot", visibility: "private" }]; },
    async createBot() { creates += 1; throw new Error("qa_seed_request_outcome_unknown"); },
  };
  const result = await seedPrivateBot({ client, spaceId: "space-8", batchId: "batch-8" });
  assert.equal(result.reconciled, true);
  assert.equal(creates, 1);
});

test("batch name collision with a non-private Bot fails closed", async () => {
  const client = {
    async listProjects() { return [{ id: "bot-public", name: "NAELAO QA batch-8b Bot", visibility: "public" }]; },
  };
  await assert.rejects(seedPrivateBot({ client, spaceId: "space-8b", batchId: "batch-8b" }), /qa_seed_batch_bot_not_private/);
});

test("uncertain owner chat creation reconciles its private primary chat without replay", async () => {
  let lists = 0;
  let creates = 0;
  const client = {
    async listOwnerChats() { lists += 1; return lists === 1 ? [] : [{ id: "chat-9", title: "NAELAO QA batch-9 Owner Chat", thread_tier: "tier_4_scratchpad", thread_kind: "primary" }]; },
    async createOwnerChat() { creates += 1; throw new Error("qa_seed_request_outcome_unknown"); },
  };
  const result = await seedOwnerChat({ client, spaceId: "space-9", botId: "bot-9", batchId: "batch-9" });
  assert.equal(result.reconciled, true);
  assert.equal(creates, 1);
});

test("public file seed is idempotent and reconciles a lost create response", async () => {
  let listed = 0;
  let created = 0;
  const file = { artifact_id: "artifact-1", filename: "naelao-qa-file-1.txt" };
  const client = {
    async listArtifacts() { listed += 1; return listed < 2 ? [] : [file]; },
    async createArtifact() { created += 1; throw new Error("qa_seed_request_outcome_unknown"); },
  };
  const result = await seedPublicFile({ client, spaceId: "space-1", batchId: "file-1" });
  assert.equal(result.reconciled, true);
  assert.equal(result.file.artifact_id, "artifact-1");
  assert.equal(created, 1);
  assert.equal((await seedPublicFile({ client: { ...client, async listArtifacts() { return [file]; } }, spaceId: "space-1", batchId: "file-1" })).created, false);
});

test("public seed client lists and creates text artifacts through Product API routes", async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url: String(url), init });
    const path = new URL(url).pathname;
    if (path.endsWith("/end-users/login")) return Response.json({ end_user_id: "owner-1", session_token: "nps_test" });
    if (path.endsWith("/artifacts")) return init.method === "POST"
      ? Response.json({ artifact_id: "artifact-2", filename: "naelao-qa-file-2.txt" }, { status: 201 })
      : Response.json({ data: [] });
    return Response.json({});
  };
  const client = createPublicApiClient({ baseUrl: "http://127.0.0.1:8787", productId: "product-1", fetcher });
  await client.login("qa@example.test", "secret");
  assert.deepEqual(await client.listArtifacts("space-2"), []);
  await client.createArtifact("space-2", "naelao-qa-file-2.txt", "synthetic");
  const create = calls[2];
  assert.equal(new URL(create.url).pathname, "/v1/spaces/space-2/artifacts");
  assert.deepEqual(JSON.parse(create.init.body), { filename: "naelao-qa-file-2.txt", content_type: "text/plain; charset=utf-8", content: "synthetic" });
});

test("public schedule seed is idempotent, reconciles a lost response, and refuses enabled name collisions", async () => {
  let lists = 0;
  let creates = 0;
  const schedule = { id: "job-1", name: "NAELAO QA schedule-1 Schedule", enabled: false };
  const client = {
    async listScheduledJobs() { lists += 1; return lists === 1 ? [] : [schedule]; },
    async createScheduledJob() { creates += 1; throw new Error("qa_seed_request_outcome_unknown"); },
  };
  const reconciled = await seedDisabledSchedule({ client, spaceId: "space-1", botId: "bot-1", batchId: "schedule-1" });
  assert.equal(reconciled.reconciled, true);
  assert.equal(creates, 1);
  await assert.rejects(seedDisabledSchedule({ client: { async listScheduledJobs() { return [{ ...schedule, enabled: true }]; } },
    spaceId: "space-1", botId: "bot-1", batchId: "schedule-1" }), /qa_seed_batch_schedule_enabled/);
  // The live API stores `enabled` as a SQLite integer.
  const intDisabled = await seedDisabledSchedule({ client: { async listScheduledJobs() { return [{ ...schedule, enabled: 0 }]; } },
    spaceId: "space-1", botId: "bot-1", batchId: "schedule-1" });
  assert.equal(intDisabled.created, false);
  await assert.rejects(seedDisabledSchedule({ client: { async listScheduledJobs() { return [{ ...schedule, enabled: 1 }]; } },
    spaceId: "space-1", botId: "bot-1", batchId: "schedule-1" }), /qa_seed_batch_schedule_enabled/);
});

test("public seed API creates only disabled schedules with the private Bot", async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url: String(url), init });
    const path = new URL(url).pathname;
    if (path.endsWith("/end-users/login")) return Response.json({ end_user_id: "owner-1", session_token: "nps_test" });
    if (path.endsWith("/scheduled-jobs")) return init.method === "POST"
      ? Response.json({ id: "job-2", name: "NAELAO QA schedule-2 Schedule", enabled: false }, { status: 201 })
      : Response.json({ data: [] });
    return Response.json({});
  };
  const client = createPublicApiClient({ baseUrl: "http://127.0.0.1:8787", productId: "product-1", fetcher });
  await client.login("qa@example.test", "secret");
  await client.listScheduledJobs("space-2");
  await client.createScheduledJob("space-2", "bot-2", "NAELAO QA schedule-2 Schedule");
  const create = calls[2];
  assert.equal(new URL(create.url).pathname, "/v1/spaces/space-2/scheduled-jobs");
  assert.deepEqual(JSON.parse(create.init.body), { name: "NAELAO QA schedule-2 Schedule", project_id: "bot-2",
    cron_expression: "0 0 1 1 *", script_name: "qa_fixture_noop", enabled: false });
});

test("public seed client uses Product routes and explicitly creates a private Bot and owner Chat", async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url: String(url), init });
    const path = new URL(url).pathname;
    if (path.endsWith("/end-users/login")) return Response.json({ end_user_id: "owner-1", session_token: "nps_test" });
    if (path.endsWith("/spaces/space-10/projects")) return Response.json({ id: "bot-10", name: "NAELAO QA batch-10 Bot", visibility: "private" });
    if (path.endsWith("/spaces/space-10/threads")) return Response.json({ id: "chat-10", thread_tier: "tier_4_scratchpad", thread_kind: "primary" });
    if (path.endsWith("/spaces/space-10/projects")) return Response.json({ data: [] });
    return Response.json({ data: [] });
  };
  const client = createPublicApiClient({ baseUrl: "http://127.0.0.1:8787", productId: "product-10", fetcher });
  await client.login("qa@example.test", "secret");
  const bot = await client.createBot("space-10", "NAELAO QA batch-10 Bot");
  const chat = await client.createOwnerChat("space-10", bot.id, "NAELAO QA batch-10 Owner Chat");
  assert.equal(bot.visibility, "private");
  assert.equal(chat.thread_tier, "tier_4_scratchpad");
  const createBot = calls[1];
  const createChat = calls[2];
  assert.equal(new URL(createBot.url).pathname, "/v1/spaces/space-10/projects");
  assert.deepEqual(JSON.parse(createBot.init.body), { name: "NAELAO QA batch-10 Bot", visibility: "private" });
  assert.equal(new URL(createChat.url).pathname, "/v1/spaces/space-10/threads");
  assert.deepEqual(JSON.parse(createChat.init.body), {
    project_id: "bot-10", title: "NAELAO QA batch-10 Owner Chat", thread_tier: "tier_4_scratchpad", thread_kind: "primary",
  });
});

test("seed CLI skips the file step for product sessions unless asked", async () => {
  const TITLE = "NAELAO QA cli-1 Owner Chat";
  const calls = [];
  const fetcher = async (url, init = {}) => {
    const path = new URL(url).pathname;
    calls.push(`${init.method ?? "GET"} ${path}`);
    if (path.endsWith("/end-users/login")) return Response.json({ end_user_id: "u1", session_token: "nps_x" });
    if (path.endsWith("/my-spaces")) return Response.json({ data: [{ id: "space-1", name: "NAELAO QA cli-1", status: "active" }] });
    if (path.endsWith("/projects")) return Response.json({ data: [{ id: "bot-1", name: "NAELAO QA cli-1 Bot", visibility: "private", status: "active", default_agent_id: "a1" }] });
    if (path.endsWith("/threads")) return Response.json({ data: [{ id: "chat-1", title: TITLE, project_id: "bot-1", status: "active", thread_tier: "tier_4_scratchpad", thread_kind: "primary" }] });
    if (path.endsWith("/scheduled-jobs")) return Response.json({ data: [{ id: "job-1", name: "NAELAO QA cli-1 Schedule", enabled: 0 }] });
    return Response.json({ error_code: "unexpected" }, { status: 500 });
  };
  const env = { NAELAO_QA_PRODUCT_ID: "product-1", NAELAO_QA_EMAIL: "qa@example.com", NAELAO_QA_PASSWORD: "x", NAELAO_QA_BATCH_ID: "cli-1" };
  let out;
  try { out = JSON.parse(await runCli(env, ["seed"], fetcher)); } catch (error) { assert.fail(`${error.message}: ${calls.join(" | ")}`); }
  assert.deepEqual(out.file, { skipped: "product_session_has_no_file_route" });
  assert.equal(calls.some((c) => c.includes("/artifacts")), false);
});

test("unseed falls back to deleting only the batch schedule when the Space delete is refused", async () => {
  const deletedJobs = [];
  const client = {
    async listSpaces() { return [{ id: "space-4", name: "NAELAO QA batch-4", space_status: "active" }]; },
    async deleteSpace() { throw new Error("qa_seed_http_401_unauthorized"); },
    async listScheduledJobs() { return [{ id: "job-4", name: "NAELAO QA batch-4 Schedule", enabled: 0 }, { id: "other", name: "Customer job" }]; },
    async deleteScheduledJob(spaceId, jobId) { deletedJobs.push(`${spaceId}/${jobId}`); },
  };
  const result = await unseedFreshSpace({ client, batchId: "batch-4" });
  assert.deepEqual(deletedJobs, ["space-4/job-4"]);
  assert.equal(result.deleted, false);
  assert.equal(result.schedule_deleted, true);
  assert.deepEqual(result.residue, ["space", "bot", "owner_chat"]);
  await assert.rejects(unseedFreshSpace({ client: { ...client, async deleteSpace() { throw new Error("qa_seed_http_500_x"); } }, batchId: "batch-4" }), /qa_seed_http_500_x/);
});
