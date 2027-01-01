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
