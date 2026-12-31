import { getDOName } from "@naelao/crypto";
import { mintInternalToken, upgradeInternalRequest, signingFetcher } from "@naelao/http";
import { createSpaceRecord, type CreateSpaceEnv } from "./create-space.js";
import { getQaSeedRunMode, QA_SEED_TICK_MS, runQaSeedBatch } from "./qa-seed-smoke.js";
import { runPrivateChatSeedFixture } from "./qa-seed-private-chat.js";
import { traced } from "@naelao/tracing";

const TENANT = "3bc4f42b-cec3-4bb2-8a70-e4abab3aa5e4";
const OWNER = "89801a91-e670-47d2-a10d-1ac8bfdc7c71";
const NAME = "W0 Isolated Seed Smoke";

interface RunnerEnv extends CreateSpaceEnv {
  QA_SEED_ENABLED?: string;
  QA_SEED_SECRET?: string;
  QA_SEED_RUN_REQUEST?: string;
  QA_SEED_AUTH_WORKER?: Fetcher;
  QA_SEED_SPACES_WORKER?: Fetcher;
  BILLING_WORKER?: Fetcher;
  AGENTS_WORKER?: Fetcher;
}

export async function runPrivateStagingSeedSmoke(env: RunnerEnv, scheduledTime: number) {
  const raw = env.QA_SEED_RUN_REQUEST;
  // Cleanup explicitly reuses the exact failed smoke batch, never the new tick.
  const parts = raw?.split(":") ?? [];
  const mode = getQaSeedRunMode(env.ENVIRONMENT ?? "", env.QA_SEED_ENABLED, parts.slice(0, 2).join(":"), scheduledTime, Date.now());
  // The armed tick (the request's own tick) identifies the run: it keys the lock and the batch.
  // The cron clock only decides whether the run may happen now (bounded drift, see getQaSeedRunMode).
  const armedTick = Number(parts[1]);
  const cleanupMode = mode === "cleanup" || mode === "foreground-cleanup";
  const targetTick = cleanupMode ? Number(parts[2]) : armedTick;
  if (!mode || (cleanupMode ? parts.length !== 3 : parts.length !== 2) ||
      !Number.isSafeInteger(targetTick) || (cleanupMode && (!parts[2] || String(targetTick) !== parts[2] || targetTick <= 0 || targetTick >= armedTick || targetTick % QA_SEED_TICK_MS !== 0))) return;
  if (!env.PLATFORM_SECRET || !env.QA_SEED_SECRET || !env.LOCK_DO || !env.PROVISION_QUEUE) throw new Error("w0_private_bindings_incomplete");
  if ((mode === "smoke" || mode === "cleanup") && (!env.QA_SEED_AUTH_WORKER || !env.BILLING_WORKER || !env.AGENTS_WORKER)) {
    throw new Error("w0_smoke_bindings_incomplete");
  }
  if ((mode === "foreground" || mode === "foreground-cleanup") && !env.QA_SEED_SPACES_WORKER) throw new Error("w0_foreground_spaces_binding_missing");

  const owner = await env.PLATFORM_DB.prepare(
    "SELECT o.qa_lab FROM orgs o JOIN users u ON u.id=o.owner_id AND u.org_id=o.id WHERE o.id=? AND o.owner_id=? AND o.status='active' AND u.status='active' AND u.email GLOB 'naelao-qa-seed-*@example.invalid'"
  ).bind(TENANT, OWNER).first<{ qa_lab: number }>();
  if (!owner) throw new Error("w0_target_not_the_disposable_owner");

  const lockName = await getDOName("w0-private-qa", String(armedTick), TENANT, env.PLATFORM_SECRET);
  const lock = env.LOCK_DO.get(env.LOCK_DO.idFromName(lockName));
  const acquired = await traced(lock).fetch(new Request("http://lock/acquire", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ caller_id: "w0:" + crypto.randomUUID(), ttl_ms: 180_000 }),
  }));
  if (!acquired.ok) throw new Error("w0_lock_unavailable");
  if (!(await acquired.json() as { acquired?: boolean }).acquired) return;
  // Deliberately leave the lease in place until the two-minute admission window closes.

  const rows = await env.PLATFORM_DB.prepare(
    "SELECT id,name,status,created_by FROM spaces WHERE tenant_id=? AND status!='deleted' LIMIT 2"
  ).bind(TENANT).all<{ id: string; name: string; status: string; created_by: string }>();
  if (!rows.success || rows.results.length > 1 || rows.results.some(x => x.name !== NAME || x.created_by !== OWNER))
    throw new Error("w0_target_has_unexpected_spaces");

  if (mode === "prepare" && rows.results.length === 0) {
    const created = await createSpaceRecord(env, { tenantId: TENANT, userId: OWNER, name: NAME,
      spacetypeId: "launchpad", configOverrides: { assistantEmailProvisioning: { defaultMode: "none", provisionOnCreate: false } } });
    console.log(JSON.stringify({ event: "w0_staging_qa_space_created", spaceId: created.id, status: created.status }));
    return;
  }
  const space = rows.results[0];
  if (!space || space.status !== "active") throw new Error("w0_lab_space_not_active");
  if (mode === "prepare") {
    console.log(JSON.stringify({ event: "w0_staging_qa_space_ready", spaceId: space.id }));
    return;
  }
  const headers = {
    "content-type": "application/json", "x-naelao-tenant-id": TENANT, "x-naelao-user-id": OWNER,
    "x-naelao-internal-token": await mintInternalToken(env.PLATFORM_SECRET, TENANT),
    "x-naelao-qa-seed-secret": env.QA_SEED_SECRET,
  };
  const request = (worker: Fetcher, path: string, body: Record<string, unknown>) =>
    traced(signingFetcher(worker, env.PLATFORM_SECRET!)).fetch(new Request("https://qa-seed.internal" + path, {
      method: "POST", headers, redirect: "manual", body: JSON.stringify(body),
    }));

  if (owner.qa_lab !== 1) {
    if (mode !== "smoke") throw new Error("w0_lab_not_marked_for_foreground");
    if (!env.QA_SEED_AUTH_WORKER) throw new Error("w0_auth_binding_missing");
    const marked = await request(env.QA_SEED_AUTH_WORKER, "/internal/qa/seed-org", {});
    if (!marked.ok || (await marked.json() as { qa_lab?: boolean }).qa_lab !== true) throw new Error("w0_auth_lab_mark_unverified");
  }

  if (mode === "foreground" || mode === "foreground-cleanup") {
    const receipt = await runPrivateChatSeedFixture({
      fetcher: env.QA_SEED_SPACES_WORKER!,
      headers: { ...headers, "x-naelao-role": "owner" },
      spaceId: space.id,
      ownerId: OWNER,
      batchId: "w0-foreground-" + targetTick,
      createdAt: new Date(targetTick).toISOString(),
      cleanupOnly: mode === "foreground-cleanup",
    });
    // Do not put the Space, bot, session, owner, or seeded content into operator logs.
    console.log(JSON.stringify({ event: "w0_foreground_chat_receipt", ...receipt }));
    if (!receipt.success) throw new Error("w0_foreground_seed_or_cleanup_unverified");
    return;
  }

  const receipt = await runQaSeedBatch(space.id, "w0-smoke-" + targetTick, [
    { name: "billing", call: (path, body) => request(env.BILLING_WORKER!, path, body),
      seed: "/internal/qa/seed/usage-rows", unseed: "/internal/qa/unseed",
      rows: [{ row_id: "synthetic", event_type: "llm_tokens", quantity: 1, recorded_at: new Date(targetTick).toISOString() }] },
    { name: "artifact", call: (path, body) => request(env.AGENTS_WORKER!, path, body),
      seed: "/internal/qa/seed/artifacts", unseed: "/internal/qa/unseed/artifacts",
      rows: [{ row_id: "synthetic", filename: "w0-smoke.txt", content: "Synthetic W0 QA fixture, not customer data." }] },
  ], mode === "cleanup");
  console.log(JSON.stringify({ event: "w0_staging_qa_receipt", spaceId: space.id, ...receipt }));
  if (!receipt.success) throw new Error("w0_staging_seed_or_cleanup_unverified");
}
