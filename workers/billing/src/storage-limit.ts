/** D10.M11.9: stored files per plan. Only new uploads are refused; nothing stored is removed or hidden. */
const GB = 1024 ** 3;
export const PLAN_STORAGE_BYTES: Record<string, number> = { free: GB, growth: 10 * GB, business: 100 * GB, enterprise: 1_000 * GB };
/** A check lists at most this many pages (1,000 files each); past it the account counts what was seen. */
const MAX_LIST_PAGES = 200;

export interface StorageBuckets { ARTIFACT_BUCKET?: R2Bucket; WORKSPACE_R2?: R2Bucket; KB_BUCKET?: R2Bucket }

/** Where each Space's files sit: artifacts, workspace files and chat uploads, knowledge. */
function prefixes(buckets: StorageBuckets, tenantId: string, spaceId: string): Array<[R2Bucket | undefined, string]> {
  return [
    [buckets.ARTIFACT_BUCKET, `${tenantId}/${spaceId}/`],
    [buckets.WORKSPACE_R2, `spaces/${spaceId}/`],
    [buckets.KB_BUCKET, `kb/${spaceId}/`],
    [buckets.KB_BUCKET, `staging/${tenantId}/${spaceId}/`],
    [buckets.KB_BUCKET, `autorag/${spaceId}/`],
  ];
}

/** Bytes stored for these Spaces, read from storage itself so that deleted files stop counting. Stops once over `limit`. */
export async function storedBytes(buckets: StorageBuckets, tenantId: string, spaceIds: readonly string[], limit: number): Promise<number> {
  let total = 0;
  let pages = 0;
  for (const spaceId of spaceIds) {
    for (const [bucket, prefix] of prefixes(buckets, tenantId, spaceId)) {
      if (!bucket) continue;
      let cursor: string | undefined;
      do {
        if (total >= limit || pages >= MAX_LIST_PAGES) return total;
        const page = await bucket.list({ prefix, ...(cursor ? { cursor } : {}) });
        pages++;
        for (const object of page.objects) total += object.size;
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
    }
  }
  return total;
}
