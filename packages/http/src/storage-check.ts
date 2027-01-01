import { mintInternalToken, signInternalRequest } from "./middleware.js";

export const STORAGE_FULL_MESSAGE = "The plan's storage is full. Delete some files or move to a bigger plan to upload more. Nothing already stored is removed.";

/** D10.M11.9: whether an account may add files. False only when billing says so under the new pricing;
 *  an unreachable billing worker never blocks an upload. */
export async function storageAllowsUpload(
  billing: { fetch(request: Request): Promise<Response> } | undefined, platformSecret: string, tenantId: string, spaceId: string,
): Promise<boolean> {
  if (!billing) return true;
  try {
    const response = await billing.fetch(await signInternalRequest(new Request(
      `http://billing-worker/internal/usage/storage/check?space_id=${encodeURIComponent(spaceId)}`,
      { headers: { "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": await mintInternalToken(platformSecret, tenantId) } }), platformSecret));
    if (!response.ok) return true;
    return (await response.json() as { allowed?: boolean }).allowed !== false;
  } catch {
    return true;
  }
}

export interface PlanLimitAnswer { allowed: boolean; limit: number; message: string; account: string }

/** D10.M11.9: may this account add one more of `what`? Null means no plan limit applies (old pricing, an account
 *  allowed over its limits, or billing unreachable). */
export async function planLimitCheck(
  billing: { fetch(request: Request): Promise<Response> } | undefined, platformSecret: string, tenantId: string, spaceId: string,
  what: "schedules" | "people" | "phone_numbers" | "browsers" | "mail_daily" | "mail_inboxes" | "api_calls" | "runs" | "workflows" | "computers" | "calls" | "sites",
): Promise<PlanLimitAnswer | null> {
  if (!billing) return null;
  try {
    const response = await billing.fetch(await signInternalRequest(new Request(
      `http://billing-worker/internal/usage/plan-limit?what=${what}&space_id=${encodeURIComponent(spaceId)}`,
      { headers: { "x-naelao-tenant-id": tenantId, "x-naelao-internal-token": await mintInternalToken(platformSecret, tenantId) } }), platformSecret));
    if (!response.ok) return null;
    const body = await response.json() as Partial<PlanLimitAnswer> & { applies?: boolean };
    return body.applies === true && typeof body.limit === "number"
      ? { allowed: body.allowed !== false, limit: body.limit, message: String(body.message), account: String(body.account) } : null;
  } catch {
    return null;
  }
}
