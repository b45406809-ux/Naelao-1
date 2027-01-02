// 11.G9: GET/PUT /spaces/:spaceId/projects/:projectId/model. The model is kept in PLATFORM_DB so the
// agents worker reads it on every run of the bot. Reading needs access to the bot; only its owner or
// a Space owner/admin may change it, and only to a model in the plan's catalog.
import { planModelCatalog, planOpensAnyModel } from "@naelao/billing-core";
import { isBotOwner } from "./bot-owner-authority.js";

export interface BotModelRequest {
  method: string;
  db: D1Database;
  tenantId: string;
  spaceId: string;
  projectId: string;
  userId: string;
  /** False for the tenant's own builder, who needs no bot-level authority. */
  isProductUser: boolean;
  body: unknown;
  /** AI use is limited by the plan's money here, so paid plans may pick any model. */
  creditLimitsOn?: boolean;
  loadBot: () => Promise<{ ok: true; ownerUserId: string | null | undefined } | { ok: false; status: number }>;
  /** The caller's current Space role, or null when they are not a member. */
  spaceRole: () => Promise<string | null>;
}

export interface BotModelResult { status: 200 | 400 | 403 | 404; body: Record<string, unknown> }

export async function handleBotModel(input: BotModelRequest): Promise<BotModelResult> {
  const { db, tenantId, spaceId, projectId } = input;
  const bot = await input.loadBot();
  if (!bot.ok) return bot.status === 404 ? { status: 404, body: { error_code: "project_not_found" } } : { status: 403, body: { error_code: "project_forbidden" } };
  const key = [tenantId, spaceId, projectId] as const;
  if (input.method === "GET") {
    const row = await db.prepare("SELECT model FROM bot_models WHERE tenant_id = ? AND space_id = ? AND project_id = ?").bind(...key).first<{ model: string }>();
    return { status: 200, body: { model: row?.model ?? null } };
  }
  if (input.isProductUser) {
    const role = await input.spaceRole();
    if (role === null || !(isBotOwner(bot.ownerUserId, input.userId) || role === "owner" || role === "admin")) {
      return { status: 403, body: { error_code: "bot_owner_required", message: "Only this bot's owner or a Space admin can change its model." } };
    }
  }
  const model = (input.body as { model?: unknown } | null)?.model;
  if (model === null) {
    await db.prepare("DELETE FROM bot_models WHERE tenant_id = ? AND space_id = ? AND project_id = ?").bind(...key).run();
    return { status: 200, body: { model: null } };
  }
  if (typeof model !== "string" || !model) return { status: 400, body: { error_code: "bad_request", message: "model must be a model id or null" } };
  const org = await db.prepare("SELECT plan_tier FROM orgs WHERE id = ?").bind(tenantId).first<{ plan_tier: string | null }>();
  if (!planModelCatalog(org?.plan_tier ?? "free").some((one) => one.model === model)
    && !(/^openrouter\/[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/.test(model) && planOpensAnyModel(org?.plan_tier, input.creditLimitsOn))) {
    return { status: 403, body: { error_code: "model_not_in_plan", message: "That model is not in your plan's list." } };
  }
  await db.prepare(`INSERT INTO bot_models (tenant_id, space_id, project_id, model, set_by) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(tenant_id, space_id, project_id) DO UPDATE SET model = excluded.model, set_by = excluded.set_by, updated_at = datetime('now')`)
    .bind(...key, model, input.userId).run();
  return { status: 200, body: { model } };
}
