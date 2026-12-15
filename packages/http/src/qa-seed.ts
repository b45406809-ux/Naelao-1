import type { D1Database } from "@cloudflare/workers-types";
import { verifyInternalToken } from "./middleware.js";

export interface QaSeedEnvironment {
  environment: string;
  enabled: string | undefined;
  secret: string | undefined;
  platformSecret: string;
}

function equalSecret(a: string, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return difference === 0;
}

/** Verify both staging-only gates before any QA seed side effect. */
export async function verifyQaSeedRequest(
  request: Request,
  tenantId: string,
  environment: QaSeedEnvironment,
): Promise<boolean> {
  const qaSecret = environment.secret ?? "";
  if (environment.environment !== "staging" || environment.enabled !== "true" || !qaSecret || !tenantId
    || request.headers.get("x-naelao-tenant-id") !== tenantId) return false;
  return await verifyInternalToken(request.headers.get("x-naelao-internal-token") ?? undefined, tenantId, environment.platformSecret)
    && equalSecret(qaSecret, request.headers.get("x-naelao-qa-seed-secret") ?? "");
}

/** Check the tenant marker from the authoritative platform database before seed writes. */
export async function isQaLabTenant(database: D1Database, tenantId: string): Promise<boolean> {
  if (!tenantId) return false;
  const row = await database.prepare("SELECT 1 AS enabled FROM orgs WHERE id=? AND status='active' AND qa_lab=1")
    .bind(tenantId).first<{ enabled: number }>();
  return row?.enabled === 1;
}
