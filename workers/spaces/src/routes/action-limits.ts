// D14.M1.4 (owner decision 6): the typed limits a Space puts on what its bots may spend and send. Only a signed-in
// person changes them here. Tightening applies at once; loosening needs the owner and an explicit confirmation.
import type { Hono } from "hono";
import { readBoundedRequestText, requireInternalHmac } from "@naelao/http";
import { compareStructuredLimits, type StructuredLimits } from "@naelao/security";
import { requireSpaceMembership, resolveEndUserSpaceRole } from "../space-auth.js";

const LISTS = ["recipientAllowlist", "domainsAllowlist"] as const;
const CAPS = ["maxAmountMinor", "maxMessagesPerDay"] as const;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The stored shape, or undefined when the input holds anything else. */
export function parseActionLimits(value: unknown): StructuredLimits | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  const limits: StructuredLimits = {};
  for (const [key, item] of Object.entries(input)) {
    if ((CAPS as readonly string[]).includes(key)) {
      if (!Number.isSafeInteger(item) || (item as number) < 0) return undefined;
      limits[key as typeof CAPS[number]] = item as number;
    } else if ((LISTS as readonly string[]).includes(key)) {
      if (!Array.isArray(item) || item.length > 200 || !item.every((entry) => typeof entry === "string" && entry.trim().length > 0 && entry.length <= 200)) return undefined;
      limits[key as typeof LISTS[number]] = (item as string[]).map((entry) => entry.trim().toLowerCase());
    } else if (key === "currency") {
      if (typeof item !== "string" || !/^[A-Za-z]{3}$/.test(item)) return undefined;
      limits.currency = item.toUpperCase();
    } else if (key === "quietHours") {
      const quiet = item as { start?: unknown; end?: unknown; timeZone?: unknown } | null;
      if (!quiet || typeof quiet.start !== "string" || !CLOCK.test(quiet.start) || typeof quiet.end !== "string" || !CLOCK.test(quiet.end)) return undefined;
      if (quiet.timeZone !== undefined) {
        try { new Intl.DateTimeFormat("en", { timeZone: String(quiet.timeZone) }); } catch { return undefined; }
      }
      limits.quietHours = { start: quiet.start, end: quiet.end, ...(quiet.timeZone === undefined ? {} : { timeZone: String(quiet.timeZone) }) };
    } else return undefined;
  }
  return limits;
}

type LimitsEnv = { PLATFORM_DB: D1Database; PLATFORM_SECRET: string };

export function registerActionLimitRoutes<T extends LimitsEnv>(app: Hono<{ Bindings: T }>): void {
  const path = "/spaces/:spaceId/action-limits";
  app.use(path, requireInternalHmac((c) => (c as unknown as { env: LimitsEnv }).env.PLATFORM_SECRET));
  app.use(path, requireSpaceMembership({ GET: "member", PUT: "admin" }));
  const stored = async (db: D1Database, spaceId: string, tenantId: string): Promise<StructuredLimits> => {
    const row = await db.prepare("SELECT limits_json FROM space_action_limits WHERE space_id = ? AND tenant_id = ?").bind(spaceId, tenantId).first<{ limits_json: string }>();
    return row ? JSON.parse(row.limits_json) as StructuredLimits : {};
  };
  app.get(path, async (c) => {
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    if (!tenantId) return c.json({ error_code: "unauthorized" }, 401);
    return c.json({ limits: await stored(c.env.PLATFORM_DB, c.req.param("spaceId")!, tenantId) }, 200, { "cache-control": "no-store" });
  });
  app.put(path, async (c) => {
    const spaceId = c.req.param("spaceId")!;
    const tenantId = c.req.header("x-naelao-tenant-id") ?? "";
    const userId = c.req.header("x-naelao-user-id") ?? "";
    // Only a person's own session may set limits; a service or bot identity may not.
    if (!tenantId || !userId || c.req.header("x-naelao-role") !== "product_end_user") return c.json({ error_code: "forbidden" }, 403);
    let body: { limits?: unknown; confirm_loosening?: unknown };
    try { body = JSON.parse(await readBoundedRequestText(c.req.raw, 64 * 1024)) as typeof body; }
    catch { return c.json({ error_code: "bad_request" }, 400); }
    const next = parseActionLimits(body?.limits);
    if (!next) return c.json({ error_code: "invalid_limits", message: "Check the amounts, lists and times." }, 400);
    const role = await resolveEndUserSpaceRole(c.env.PLATFORM_DB, spaceId, userId, tenantId);
    const direction = compareStructuredLimits(await stored(c.env.PLATFORM_DB, spaceId, tenantId), next);
    if (direction === "neutral") return c.json({ limits: next, direction });
    const loosens = direction !== "tighten";
    if (loosens && role !== "owner") return c.json({ error_code: "owner_required", message: "Only the Space owner can relax a limit." }, 403);
    if (loosens && body.confirm_loosening !== true) return c.json({ error_code: "confirmation_required", message: "This lets your bots do more. Confirm to save." }, 409);
    const now = Date.now();
    const json = JSON.stringify(next);
    await c.env.PLATFORM_DB.batch([
      c.env.PLATFORM_DB.prepare("INSERT INTO space_action_limits (space_id, tenant_id, limits_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(space_id) DO UPDATE SET limits_json = excluded.limits_json, updated_at = excluded.updated_at WHERE space_action_limits.tenant_id = excluded.tenant_id")
        .bind(spaceId, tenantId, json, now),
      c.env.PLATFORM_DB.prepare("INSERT INTO space_action_limit_revisions (id, tenant_id, space_id, limits_json, direction, actor_user_id, source_message_id, confirmed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)")
        .bind(crypto.randomUUID(), tenantId, spaceId, json, direction, userId, loosens ? now : null, now),
    ]);
    return c.json({ limits: next, direction });
  });
}
