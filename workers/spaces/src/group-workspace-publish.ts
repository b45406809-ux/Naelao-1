const MAX_GROUP_PUBLISH_BYTES = 2 * 1024 * 1024;
const MAX_GROUP_PUBLISH_CANDIDATES = 100;
const EXCLUDED_PATHS = new Set([".avos", ".naelao", ".git", "node_modules", ".cache", ".turbo", ".next", ".vite", "coverage", "tmp", ".tmp"]);

export function validGroupPublishPath(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > 1024 || value.startsWith("/") || value.includes("\\") || value.includes("\0")) return false;
  return value.split("/").every((part) => part && part !== "." && part !== ".." && new TextEncoder().encode(part).byteLength <= 255 &&
    !EXCLUDED_PATHS.has(part) && part !== ".env" && !(part.startsWith(".env.") && part !== ".env.example"));
}

export type GroupPublishInput = {
  bucket: R2Bucket;
  spaceId: string;
  hostBotId: string;
  groupThreadId: string;
  ownerUserId: string;
  path: string;
  expectedSourceHash: string;
  expectedDestinationHash: string | null;
};

export type GroupPublishOutcome =
  | { status: 201; data: { group_thread_id: string; path: string; size: number; sha256: string } }
  | { status: 404 | 409 | 413; error_code: string; max_bytes?: number; current_hash?: string };

async function digestHex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
}

export type GroupPublishCandidate = { path: string; size: number; source_hash: string; destination_hash: string | null; destination_too_large: boolean };
export type GroupPublishCandidatePreview = { candidates: GroupPublishCandidate[]; truncated: boolean };

/** Return a bounded, owner-authorized preview of publishable files and same-path group copies. */
export async function listGroupWorkspacePublishCandidates(input: {
  bucket: R2Bucket;
  spaceId: string;
  hostBotId: string;
  groupThreadId: string;
}): Promise<GroupPublishCandidatePreview> {
  const privatePrefix = `spaces/${input.spaceId}/projects/${input.hostBotId}/workspace/`;
  const groupPrefix = `spaces/${input.spaceId}/groups/${input.groupThreadId}/workspace/`;
  const listed = await input.bucket.list({ prefix: privatePrefix, limit: MAX_GROUP_PUBLISH_CANDIDATES });
  const candidates: GroupPublishCandidate[] = [];
  for (const item of listed.objects) {
    const path = item.key.slice(privatePrefix.length);
    if (!validGroupPublishPath(path) || item.size > MAX_GROUP_PUBLISH_BYTES || item.customMetadata?.deleted === "true") continue;
    const source = await input.bucket.get(item.key);
    if (!source || source.size > MAX_GROUP_PUBLISH_BYTES || source.customMetadata?.deleted === "true") continue;
    const sourceBytes = await source.arrayBuffer();
    if (sourceBytes.byteLength !== source.size || sourceBytes.byteLength > MAX_GROUP_PUBLISH_BYTES) continue;
    const destination = await input.bucket.get(`${groupPrefix}${path}`);
    let destinationHash: string | null = null;
    const destinationTooLarge = Boolean(destination && destination.customMetadata?.deleted !== "true" && destination.size > MAX_GROUP_PUBLISH_BYTES);
    if (destination && destination.customMetadata?.deleted !== "true" && destination.size <= MAX_GROUP_PUBLISH_BYTES) {
      const destinationBytes = await destination.arrayBuffer();
      if (destinationBytes.byteLength === destination.size) destinationHash = await digestHex(destinationBytes);
    }
    candidates.push({ path, size: sourceBytes.byteLength, source_hash: await digestHex(sourceBytes), destination_hash: destinationHash, destination_too_large: destinationTooLarge });
  }
  return { candidates, truncated: listed.truncated };
}

/** Copy exactly one owner-selected file from a private bot prefix into its group's shared prefix. */
export async function copyGroupWorkspaceFile(input: GroupPublishInput): Promise<GroupPublishOutcome> {
  const sourceKey = `spaces/${input.spaceId}/projects/${input.hostBotId}/workspace/${input.path}`;
  const destinationKey = `spaces/${input.spaceId}/groups/${input.groupThreadId}/workspace/${input.path}`;
  const source = await input.bucket.get(sourceKey);
  if (!source || source.customMetadata?.deleted === "true") return { status: 404, error_code: "group_publish_source_not_found" };
  if (source.size > MAX_GROUP_PUBLISH_BYTES) return { status: 413, error_code: "group_publish_file_too_large", max_bytes: MAX_GROUP_PUBLISH_BYTES };
  const bytes = await source.arrayBuffer();
  if (bytes.byteLength !== source.size || bytes.byteLength > MAX_GROUP_PUBLISH_BYTES) return { status: 409, error_code: "group_publish_source_changed" };
  const sourceHash = await digestHex(bytes);
  if (sourceHash !== input.expectedSourceHash) return { status: 409, error_code: "group_publish_source_changed", current_hash: sourceHash };

  const destination = await input.bucket.get(destinationKey);
  const destinationIsLive = Boolean(destination && destination.customMetadata?.deleted !== "true");
  if (destinationIsLive && input.expectedDestinationHash === null) return { status: 409, error_code: "group_publish_destination_exists" };
  if (destinationIsLive) {
    if (destination!.size > MAX_GROUP_PUBLISH_BYTES) return { status: 409, error_code: "group_publish_destination_too_large" };
    if (await digestHex(await destination!.arrayBuffer()) !== input.expectedDestinationHash) {
      return { status: 409, error_code: "group_publish_destination_changed" };
    }
  } else if (input.expectedDestinationHash !== null) {
    return { status: 409, error_code: "group_publish_destination_missing" };
  }

  const published = await input.bucket.put(destinationKey, bytes, {
    onlyIf: destination ? { etagMatches: destination.etag } : { etagDoesNotMatch: "*" },
    customMetadata: { sha256: sourceHash, publishedBy: input.ownerUserId, sourceProjectId: input.hostBotId, sourcePath: input.path },
    ...(source.httpMetadata?.contentType ? { httpMetadata: { contentType: source.httpMetadata.contentType } } : {}),
  });
  if (!published) return { status: 409, error_code: "group_publish_destination_changed" };
  return { status: 201, data: { group_thread_id: input.groupThreadId, path: input.path, size: bytes.byteLength, sha256: sourceHash } };
}
