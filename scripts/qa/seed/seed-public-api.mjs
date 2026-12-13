#!/usr/bin/env node

import { pathToFileURL } from "node:url";

const DEFAULT_API_BASE_URL = "http://127.0.0.1:8787";
const PRODUCT_ID_PATTERN = /^[A-Za-z0-9._:-]{1,160}$/;
const BATCH_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// Staging only. The workers.dev name is the same staging Router Worker; it is used where the custom
// staging host is not reachable (deploy.yml's health probe uses it too).
const STAGING_API_HOSTS = ["api.staging.naelao.com", "naelao-router-staging.crzzphillip.workers.dev"];

export function resolveApiBaseUrl(value = DEFAULT_API_BASE_URL) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("qa_seed_api_url_invalid");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((!local && (url.protocol !== "https:" || !STAGING_API_HOSTS.includes(url.hostname)))
    || (local && !["http:", "https:"].includes(url.protocol))
    || url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    throw new Error("qa_seed_api_host_not_allowed");
  }
  return url.origin;
}

function safeId(value, label) {
  if (typeof value !== "string" || !PRODUCT_ID_PATTERN.test(value)) throw new Error(`qa_seed_${label}_invalid`);
  return encodeURIComponent(value);
}

async function readJson(response) {
  const text = await response.text();
  if (text.length > 1_000_000) throw new Error("qa_seed_response_too_large");
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new Error("qa_seed_response_invalid_json");
  }
}

export function createPublicApiClient({ baseUrl, productId, fetcher = fetch }) {
  const origin = resolveApiBaseUrl(baseUrl);
  const product = safeId(productId, "product_id");
  let sessionHeaders = null;

  async function request(path, { method = "GET", body, authenticated = true, productScoped = true } = {}) {
    const headers = new Headers({ accept: "application/json" });
    if (body !== undefined) headers.set("content-type", "application/json");
    if (authenticated) {
      if (!sessionHeaders) throw new Error("qa_seed_session_required");
      for (const [name, value] of Object.entries(sessionHeaders)) headers.set(name, value);
    }
    let response;
    try {
      response = await fetcher(new URL(productScoped ? `/v1/spaces/${product}${path}` : `/v1${path}`, origin), {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new Error("qa_seed_request_outcome_unknown");
    }
    const payload = await readJson(response);
    if (!response.ok) {
      const code = typeof payload.error_code === "string" && /^[a-z0-9_]{1,80}$/.test(payload.error_code)
        ? payload.error_code : "request_failed";
      const error = new Error(`qa_seed_http_${response.status}_${code}`);
      error.status = response.status;
      error.errorCode = code;
      throw error;
    }
    return payload;
  }

  return {
    async login(email, password) {
      if (typeof email !== "string" || !email.trim() || email.length > 320
        || typeof password !== "string" || !password || password.length > 1024) {
        throw new Error("qa_seed_credentials_required");
      }
      const result = await request("/end-users/login", {
        method: "POST", authenticated: false, body: { email: email.trim(), password },
      });
      if (typeof result.end_user_id !== "string" || typeof result.session_token !== "string"
        || !result.session_token.startsWith("nps_")) {
        throw new Error("qa_seed_login_response_invalid");
      }
      sessionHeaders = {
        authorization: `Bearer ${result.session_token}`,
        "x-naelao-end-user-id": result.end_user_id,
      };
      return { endUserId: result.end_user_id };
    },
    async listSpaces() {
      const result = await request("/my-spaces");
      if (!Array.isArray(result.data)) throw new Error("qa_seed_spaces_response_invalid");
      return result.data;
    },
    async createSpace(name) {
      return request("/spaces", { method: "POST", body: { name } });
    },
    async listProjects(spaceId) {
      const id = safeId(spaceId, "space_id");
      const result = await request(`/spaces/${id}/projects`, { productScoped: false });
      if (!Array.isArray(result.data)) throw new Error("qa_seed_projects_response_invalid");
      return result.data;
    },
    async createBot(spaceId, name) {
      const id = safeId(spaceId, "space_id");
      return request(`/spaces/${id}/projects`, {
        method: "POST", productScoped: false, body: { name, visibility: "private" },
      });
    },
    async listOwnerChats(spaceId, botId) {
      const space = safeId(spaceId, "space_id");
      const bot = safeId(botId, "bot_id");
      const result = await request(`/spaces/${space}/threads?project_id=${bot}&bot_chat=true`, { productScoped: false });
      if (!Array.isArray(result.data)) throw new Error("qa_seed_threads_response_invalid");
      return result.data;
    },
    async createOwnerChat(spaceId, botId, title) {
      const id = safeId(spaceId, "space_id");
      const bot = safeId(botId, "bot_id");
      return request(`/spaces/${id}/threads`, {
        method: "POST", productScoped: false,
        body: { project_id: bot, title, thread_tier: "tier_4_scratchpad", thread_kind: "primary" },
      });
    },
    async listArtifacts(spaceId) {
      const id = safeId(spaceId, "space_id");
      const result = await request(`/spaces/${id}/artifacts?limit=200`, { productScoped: false });
      if (!Array.isArray(result.data)) throw new Error("qa_seed_artifacts_response_invalid");
      if (result.has_more) throw new Error("qa_seed_artifacts_pagination_unsupported");
      return result.data;
    },
    async createArtifact(spaceId, filename, content) {
      const id = safeId(spaceId, "space_id");
      return request(`/spaces/${id}/artifacts`, { method: "POST", productScoped: false,
        body: { filename, content_type: "text/plain; charset=utf-8", content } });
    },
    async listScheduledJobs(spaceId) {
      const id = safeId(spaceId, "space_id");
      const result = await request(`/spaces/${id}/scheduled-jobs`, { productScoped: false });
      if (!Array.isArray(result.data)) throw new Error("qa_seed_scheduled_jobs_response_invalid");
      return result.data;
    },
    async createScheduledJob(spaceId, projectId, name) {
      const id = safeId(spaceId, "space_id");
      return request(`/spaces/${id}/scheduled-jobs`, { method: "POST", productScoped: false,
        body: { name, project_id: projectId, cron_expression: "0 0 1 1 *", script_name: "qa_fixture_noop", enabled: false } });
    },
    async deleteScheduledJob(spaceId, jobId) {
      const id = safeId(spaceId, "space_id");
      const job = safeId(jobId, "job_id");
      return request(`/spaces/${id}/scheduled-jobs/${job}`, { method: "DELETE", productScoped: false });
    },
    async getUsage(spaceId) {
      const id = safeId(spaceId, "space_id");
      return request(`/spaces/${id}/usage`, { productScoped: false });
    },
    async deleteSpace(spaceId) {
      const id = safeId(spaceId, "space_id");
      return request(`/spaces/${id}`, { method: "DELETE", productScoped: false });
    },
  };
}

export function qaSpaceName(batchId) {
  if (typeof batchId !== "string" || !BATCH_ID_PATTERN.test(batchId)) throw new Error("qa_seed_batch_id_invalid");
  return `NAELAO QA ${batchId}`;
}

export function qaBotName(batchId) {
  return `${qaSpaceName(batchId)} Bot`;
}

export function qaOwnerChatTitle(batchId) {
  return `${qaSpaceName(batchId)} Owner Chat`;
}

export function qaFileName(batchId) {
  // Batch IDs are restricted to a filename-safe alphabet by qaSpaceName.
  return `naelao-qa-${batchId}.txt`;
}

export function qaFileContent(batchId) {
  return `Naelao QA fixture ${batchId}\nSynthetic public API seed file.\n`;
}

export function qaScheduleName(batchId) {
  return `${qaSpaceName(batchId)} Schedule`;
}

// The scheduled-jobs API returns SQLite integers for `enabled` (0/1); treat 0 and false alike.
const isDisabled = (job) => job?.enabled === false || job?.enabled === 0;

export async function seedDisabledSchedule({ client, spaceId, botId, batchId }) {
  const name = qaScheduleName(batchId);
  const findExisting = async () => {
    const matches = (await client.listScheduledJobs(spaceId)).filter((job) => job?.name === name);
    if (matches.length > 1) throw new Error("qa_seed_duplicate_batch_schedules");
    return matches[0] ?? null;
  };
  const existing = await findExisting();
  if (existing) {
    if (!isDisabled(existing)) throw new Error("qa_seed_batch_schedule_enabled");
    return { schedule: existing, created: false };
  }
  try {
    const schedule = await client.createScheduledJob(spaceId, botId, name);
    if (typeof schedule.id !== "string" || schedule.name !== name || !isDisabled(schedule))
      throw new Error("qa_seed_schedule_create_response_invalid");
    return { schedule, created: true };
  } catch (error) {
    const reconciled = await findExisting();
    if (reconciled) {
      if (!isDisabled(reconciled)) throw new Error("qa_seed_batch_schedule_enabled");
      return { schedule: reconciled, created: false, reconciled: true };
    }
    throw error;
  }
}

export async function seedPublicFile({ client, spaceId, batchId }) {
  const filename = qaFileName(batchId);
  const matches = (await client.listArtifacts(spaceId)).filter((item) => item?.filename === filename);
  if (matches.length > 1) throw new Error("qa_seed_duplicate_batch_files");
  if (matches.length === 1) return { file: matches[0], created: false };
  try {
    const file = await client.createArtifact(spaceId, filename, qaFileContent(batchId));
    if (typeof file.artifact_id !== "string" || file.filename !== filename) throw new Error("qa_seed_file_create_response_invalid");
    return { file, created: true };
  } catch (error) {
    const reconciled = (await client.listArtifacts(spaceId)).filter((item) => item?.filename === filename);
    if (reconciled.length === 1) return { file: reconciled[0], created: false, reconciled: true };
    if (reconciled.length > 1) throw new Error("qa_seed_duplicate_batch_files");
    throw error;
  }
}

async function reconcileNamedResource(list, name, label) {
  const matches = list.filter((item) => item?.name === name && item?.status !== "archived");
  if (matches.length > 1) throw new Error(`qa_seed_duplicate_batch_${label}`);
  return matches[0] ?? null;
}

export async function seedPrivateBot({ client, spaceId, batchId }) {
  const name = qaBotName(batchId);
  const existing = await reconcileNamedResource(await client.listProjects(spaceId), name, "bots");
  if (existing) {
    if (existing.visibility !== "private") throw new Error("qa_seed_batch_bot_not_private");
    return { bot: existing, created: false };
  }
  try {
    const bot = await client.createBot(spaceId, name);
    if (typeof bot.id !== "string" || !bot.id || bot.visibility !== "private") {
      throw new Error("qa_seed_bot_create_response_invalid");
    }
    return { bot, created: true };
  } catch (error) {
    const reconciled = await reconcileNamedResource(await client.listProjects(spaceId), name, "bots");
    if (reconciled) {
      if (reconciled.visibility !== "private") throw new Error("qa_seed_batch_bot_not_private");
      return { bot: reconciled, created: false, reconciled: true };
    }
    throw error;
  }
}

export async function seedOwnerChat({ client, spaceId, botId, batchId }) {
  const title = qaOwnerChatTitle(batchId);
  const findExisting = async () => {
    const matches = (await client.listOwnerChats(spaceId, botId)).filter((chat) =>
      chat?.title === title && chat?.thread_tier === "tier_4_scratchpad" && chat?.thread_kind === "primary");
    if (matches.length > 1) throw new Error("qa_seed_duplicate_batch_owner_chats");
    return matches[0] ?? null;
  };
  const existing = await findExisting();
  if (existing) return { chat: existing, created: false };
  try {
    const chat = await client.createOwnerChat(spaceId, botId, title);
    if (typeof chat.id !== "string" || !chat.id || chat.thread_tier !== "tier_4_scratchpad") {
      throw new Error("qa_seed_owner_chat_create_response_invalid");
    }
    return { chat, created: true };
  } catch (error) {
    const reconciled = await findExisting();
    if (reconciled) return { chat: reconciled, created: false, reconciled: true };
    throw error;
  }
}

export async function seedFreshBotAndOwnerChat({ client, space, batchId }) {
  const { bot, created: botCreated } = await seedPrivateBot({ client, spaceId: space.id, batchId });
  const { chat, created: chatCreated } = await seedOwnerChat({ client, spaceId: space.id, botId: bot.id, batchId });
  return { bot, chat, botCreated, chatCreated };
}

export async function seedFreshSpace({ client, batchId }) {
  const name = qaSpaceName(batchId);
  const existing = (await client.listSpaces()).filter((space) => space?.name === name && space?.space_status !== "deleted");
  if (existing.length > 1) throw new Error("qa_seed_duplicate_batch_spaces");
  if (existing.length === 1) return { space: existing[0], created: false };
  try {
    const space = await client.createSpace(name);
    if (typeof space.id !== "string" || !space.id) throw new Error("qa_seed_create_response_invalid");
    return { space, created: true };
  } catch (error) {
    // A create response may be lost after the server committed. Reconcile by the stable batch
    // name before reporting uncertainty; never repeat a non-idempotent POST automatically.
    const reconciled = (await client.listSpaces()).filter((space) => space?.name === name && space?.space_status !== "deleted");
    if (reconciled.length === 1) return { space: reconciled[0], created: false, reconciled: true };
    if (reconciled.length > 1) throw new Error("qa_seed_duplicate_batch_spaces");
    throw error;
  }
}

export async function unseedFreshSpace({ client, batchId }) {
  const name = qaSpaceName(batchId);
  const matches = (await client.listSpaces()).filter((space) => space?.name === name && space?.space_status !== "deleted");
  if (matches.length === 0) return { deleted: false, reason: "not_found" };
  if (matches.length !== 1 || typeof matches[0].id !== "string") throw new Error("qa_seed_batch_space_ambiguous");
  try {
    await client.deleteSpace(matches[0].id);
  } catch (error) {
    // Product sessions cannot delete a Space, Bot or chat through the public API (D-057). Remove
    // the one batch object they can (its disabled schedule) and report the rest as named residue.
    if (!/^qa_seed_http_(401|403)_/.test(error instanceof Error ? error.message : "") || !client.deleteScheduledJob) throw error;
    const scheduleName = qaScheduleName(batchId);
    const schedules = (await client.listScheduledJobs(matches[0].id)).filter((job) => job?.name === scheduleName);
    if (schedules.length > 1) throw new Error("qa_seed_duplicate_batch_schedules");
    for (const job of schedules) await client.deleteScheduledJob(matches[0].id, job.id);
    return { deleted: false, spaceId: matches[0].id, reason: "product_session_cannot_delete_space",
      schedule_deleted: schedules.length === 1, residue: ["space", "bot", "owner_chat"] };
  }
  return { deleted: true, spaceId: matches[0].id };
}

function readArgs(argv) {
  const [command, ...rest] = argv;
  if (command === "--help" || command === "-h") return { help: true };
  if (!["seed", "unseed"].includes(command)) throw new Error("qa_seed_usage");
  if (rest.length) throw new Error("qa_seed_usage");
  return { command };
}

export async function runCli(env = process.env, argv = process.argv.slice(2), fetcher = fetch) {
  const args = readArgs(argv);
  if (args.help) {
    return "Usage: node scripts/qa/seed/seed-public-api.mjs <seed|unseed>\nRequired env: NAELAO_QA_PRODUCT_ID, NAELAO_QA_EMAIL, NAELAO_QA_PASSWORD, NAELAO_QA_BATCH_ID\nOptional env: NAELAO_QA_SEED_FILE=1 (builder-session file route), NAELAO_QA_API_BASE_URL (local default; staging must be https://api.staging.naelao.com or https://naelao-router-staging.crzzphillip.workers.dev)";
  }
  const { NAELAO_QA_PRODUCT_ID: productId, NAELAO_QA_EMAIL: email, NAELAO_QA_PASSWORD: password, NAELAO_QA_BATCH_ID: batchId } = env;
  if (!productId || !email || !password || !batchId) throw new Error("qa_seed_environment_incomplete");
  const client = createPublicApiClient({ baseUrl: env.NAELAO_QA_API_BASE_URL, productId, fetcher });
  await client.login(email, password);
  if (args.command === "seed") {
    const result = await seedFreshSpace({ client, batchId });
    const botSeed = await seedFreshBotAndOwnerChat({ client, space: result.space, batchId });
    const scheduleSeed = await seedDisabledSchedule({ client, spaceId: result.space.id, botId: botSeed.bot.id, batchId });
    // Product sessions have no file-create route until a chat has a session (its first message),
    // so the public seed skips the file by default; bulk files come from the staging seed writer.
    const fileSeed = env.NAELAO_QA_SEED_FILE === "1"
      ? await seedPublicFile({ client, spaceId: result.space.id, batchId })
      : null;
    return JSON.stringify({ batch_id: batchId, space_created: result.created,
      space: { id: result.space.id, name: result.space.name, status: result.space.space_status ?? result.space.status },
      bot: { id: botSeed.bot.id, name: botSeed.bot.name, created: botSeed.botCreated },
      owner_chat: { id: botSeed.chat.id, title: botSeed.chat.title, created: botSeed.chatCreated },
      file: fileSeed ? { id: fileSeed.file.artifact_id, filename: fileSeed.file.filename, created: fileSeed.created }
        : { skipped: "product_session_has_no_file_route" },
      schedule: { id: scheduleSeed.schedule.id, name: scheduleSeed.schedule.name, enabled: scheduleSeed.schedule.enabled, created: scheduleSeed.created } });
  }
  return JSON.stringify({ batch_id: batchId, ...(await unseedFreshSpace({ client, batchId })) });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const output = await runCli();
    process.stdout.write(`${output}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "qa_seed_failed"}\n`);
    process.exitCode = 1;
  }
}
