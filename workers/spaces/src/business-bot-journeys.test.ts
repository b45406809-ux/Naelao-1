import { BUSINESS_BOT_SPACE_TEMPLATES, PERSONAL_ASSISTANT_SPACE_TEMPLATE, resolveAssistantChannels } from "@naelao/agent-sdk";
import { validateCronExpression } from "@naelao/events";
import { evaluateBlueprintSecurity } from "@naelao/security";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { composeUniversalPrompt, defaultManifest } from "../../agents/src/script-engine/prompt-assembly.js";
import { createFakeD1 } from "../../../tests/stubs/d1-sqlite.js";
import { activateBlueprintStarter, previewBlueprintActivation, recordFirstSuccess } from "./blueprint-activation.js";
import { loadCertifiedBlueprint } from "./certified-blueprint.js";
import { SpaceDO } from "./do/SpaceDO.js";

const migration = readFileSync(new URL("../../../infra/migrations/0353_scheduled_job_revisions.sql", import.meta.url), "utf8");
function database() {
  const db = createFakeD1([
    `CREATE TABLE spaces (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, config_json TEXT)`,
    `CREATE TABLE scheduled_jobs (id TEXT PRIMARY KEY, space_id TEXT NOT NULL, tenant_id TEXT NOT NULL, project_id TEXT NOT NULL,
      name TEXT NOT NULL, cron_expression TEXT NOT NULL, script_name TEXT NOT NULL, params TEXT NOT NULL DEFAULT '{}', agent_id TEXT,
      goal TEXT, quiet_hours_start TEXT, quiet_hours_end TEXT, quiet_hours_timezone TEXT NOT NULL, approved_actions_json TEXT NOT NULL,
      max_run_credits INTEGER NOT NULL, enabled INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      created_by_user_id TEXT, workflow_template_id TEXT, seed_batch_id TEXT)`,
  ]);
  db.db.exec(migration);
  db.db.exec("INSERT INTO spaces VALUES ('space-1','tenant-1',NULL)");
  return db;
}

/** The real installer over a recording SQL store: no model, no network. */
async function install(blueprint: Parameters<SpaceDO["instantiateBlueprint"]>[0]) {
  const writes: Array<{ table: string; args: unknown[] }> = [];
  const sql = { exec: (query: string, ...args: unknown[]) => {
    const table = /^\s*INSERT INTO (\w+)/.exec(query)?.[1];
    if (table) writes.push({ table, args });
    return { rowsWritten: 1, toArray: () => [], one: () => undefined, raw: function* () {}, [Symbol.iterator]: function* () {} };
  } };
  const stored = new Map<string, unknown>();
  const objects = new Map<string, string>();
  const bucket = { put: async (key: string, value: unknown) => { objects.set(key, typeof value === "string" ? value : new TextDecoder().decode(value as Uint8Array)); return { etag: "1" }; },
    get: async () => null, head: async () => null, delete: async () => {} };
  const space = new SpaceDO({ storage: { sql, transactionSync: (run: () => unknown) => run(), get: async (key: string) => stored.get(key),
    put: async (key: string, value: unknown) => { stored.set(key, value); } } } as never, { PLATFORM_DB: database(), SCRIPTS_R2: bucket } as never);
  const result = await space.instantiateBlueprint(blueprint, "space-1", "");
  return { result, stored, objects, rows: (name: string) => writes.filter((write) => write.table === name) };
}

describe.each(BUSINESS_BOT_SPACE_TEMPLATES)("11.G10 journey: $id", (template) => {
  it("installs a working bot with paused jobs and no paid channel", async () => {
    const loaded = await loadCertifiedBlueprint({ REFERENCE_TEMPLATES_ENABLED: "true", PLATFORM_DB: database() as never }, "tenant-1", template.id);
    const blueprint = loaded!.blueprint;
    expect(evaluateBlueprintSecurity(blueprint).publishable).toBe(true);

    const preview = previewBlueprintActivation(blueprint, new Map(), new Map());
    expect(preview).toMatchObject({ ready: true, setup_credentials: [] });
    expect(preview.scheduled_jobs.length).toBeGreaterThan(0);
    expect(preview.scheduled_jobs.every((job) => job.enabled === false && validateCronExpression(job.cron_expression) === null)).toBe(true);

    const bot = await install(blueprint);
    const project = template.projects[0]!;
    expect(bot.result).toMatchObject({ taskCount: project.initialTasks.length, fileCount: project.starterFiles.length });
    expect(bot.rows("agent_definitions")).toHaveLength(1);
    // The chat worker loads the bot's configuration from R2; without it every message fails.
    const directory = `spaces/space-1/agents/${bot.rows("agent_definitions")[0]!.args[0]}/`;
    expect(bot.objects.get(`${directory}system-prompt.md`)).toBe(project.systemPrompt);
    expect(JSON.parse(bot.objects.get(`${directory}scripts.json`)!).prebuilt.length).toBeGreaterThan(0);
    // What the model reads: the bot's own name, role and instructions, and never the Space Assistant's identity.
    const prompt = composeUniversalPrompt({ planner: true, manifest: { ...defaultManifest("worker"), prompts: {
      systemPrompt: bot.objects.get(`${directory}system-prompt.md`)!, instructions: "Follow the configured agent rules.",
      userCustomInstructions: bot.objects.get(`${directory}agents.md`)! } } });
    expect(prompt).toContain(`Name: ${project.name}`);
    expect(prompt).toContain(project.systemPrompt!.split(".")[0]);
    expect(prompt).not.toContain("Space Assistant");
    const channels = resolveAssistantChannels("project_assistant", bot.stored.get(`channels:template-project:${bot.result.projectIds[0]}`) as never);
    expect(channels.enabled).toMatchObject({ chat: true, phone: false, whatsapp: false });

    const db = database();
    const input = { spaceId: "space-1", tenantId: "tenant-1", userId: "owner-1", blueprint, projectIds: bot.result.projectIds, now: 1_000 };
    expect(await activateBlueprintStarter(db as never, input)).toEqual({ scheduled_jobs_created: preview.scheduled_jobs.length });
    // A repeated activation adds nothing and keeps the first start time.
    expect(await activateBlueprintStarter(db as never, { ...input, now: 9_000 })).toEqual({ scheduled_jobs_created: 0 });
    const jobs = db.db.prepare("SELECT * FROM scheduled_jobs").all() as Array<Record<string, unknown>>;
    expect(jobs).toHaveLength(preview.scheduled_jobs.length);
    for (const job of jobs) expect(job).toMatchObject({ enabled: 0, status: "paused", next_run_at: null, approved_actions_json: "[]",
      project_id: bot.result.projectIds[0], active_revision_id: expect.any(String) });

    expect(await recordFirstSuccess(db as never, { spaceId: "space-1", tenantId: "tenant-1", now: 61_000 })).toEqual({ first_success_ms: 60_000 });
    expect(await recordFirstSuccess(db as never, { spaceId: "space-1", tenantId: "tenant-1", now: 99_000 })).toEqual({ first_success_ms: 60_000 });
  });
});

describe("11.G3 time to first success", () => {
  const input = { spaceId: "space-1", tenantId: "tenant-1", userId: "owner-1", projectIds: ["p1"], now: 5 };
  it("starts the clock for the personal assistant starter, which has no jobs", async () => {
    const db = database();
    expect(await activateBlueprintStarter(db as never, { ...input, blueprint: PERSONAL_ASSISTANT_SPACE_TEMPLATE })).toEqual({ scheduled_jobs_created: 0 });
    expect(await recordFirstSuccess(db as never, { spaceId: "space-1", tenantId: "tenant-1", now: 25 })).toEqual({ first_success_ms: 20 });
  });
  it("records nothing for a Space that took no starter, or another tenant's", async () => {
    const db = database();
    expect(await recordFirstSuccess(db as never, { spaceId: "space-1", tenantId: "tenant-1", now: 25 })).toEqual({ first_success_ms: null });
    await activateBlueprintStarter(db as never, { ...input, blueprint: PERSONAL_ASSISTANT_SPACE_TEMPLATE });
    expect(await recordFirstSuccess(db as never, { spaceId: "space-1", tenantId: "tenant-2", now: 25 })).toEqual({ first_success_ms: null });
  });
});
