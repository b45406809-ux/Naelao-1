import { describe, expect, it } from "vitest";
import { copyGroupWorkspaceFile, listGroupWorkspacePublishCandidates, validGroupPublishPath } from "./group-workspace-publish.js";

function sha256(bytes: Uint8Array): Promise<string> {
  return crypto.subtle.digest("SHA-256", bytes).then((digest) => [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join(""));
}

function bucketFixture() {
  const objects = new Map<string, { bytes: Uint8Array; etag: string; customMetadata: Record<string, string>; contentType?: string }>();
  let etag = 0;
  const bucket = {
    list: async ({ prefix, limit }: { prefix: string; limit: number }) => ({
      objects: [...objects.entries()].filter(([key]) => key.startsWith(prefix)).slice(0, limit).map(([key, row]) => ({ key, size: row.bytes.length, customMetadata: row.customMetadata })),
      truncated: false,
    }),
    get: async (key: string) => {
      const row = objects.get(key);
      return row ? { key, size: row.bytes.length, etag: row.etag, customMetadata: row.customMetadata,
        httpMetadata: { contentType: row.contentType }, arrayBuffer: async () => row.bytes.slice().buffer } : null;
    },
    put: async (key: string, value: Uint8Array | ArrayBuffer, options?: { onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string }; customMetadata?: Record<string, string>; httpMetadata?: { contentType?: string } }) => {
      const old = objects.get(key);
      if (options?.onlyIf?.etagMatches && old?.etag !== options.onlyIf.etagMatches) return null;
      if (options?.onlyIf?.etagDoesNotMatch === "*" && old) return null;
      const bytes = value instanceof Uint8Array ? value.slice() : new Uint8Array(value);
      const next = { bytes, etag: `etag-${++etag}`, customMetadata: options?.customMetadata ?? {}, contentType: options?.httpMetadata?.contentType };
      objects.set(key, next);
      return { etag: next.etag };
    },
  } as unknown as R2Bucket;
  return { bucket, objects };
}

const input = {
  spaceId: "space-a", hostBotId: "bot-a", groupThreadId: "group-a", ownerUserId: "owner-a", path: "reports/summary.md",
};

describe("group private-file publication", () => {
  it("accepts only bounded relative paths and rejects secrets or traversal", () => {
    expect(validGroupPublishPath("reports/summary.md")).toBe(true);
    for (const path of ["../secret", "/absolute", "reports//summary", "reports\\summary", ".env", ".git/config", "node_modules/pkg/index.js"]) {
      expect(validGroupPublishPath(path)).toBe(false);
    }
  });

  it("copies one source snapshot into the group prefix with owner metadata and create CAS", async () => {
    const { bucket, objects } = bucketFixture();
    const bytes = new TextEncoder().encode("approved report");
    const sourceKey = `spaces/${input.spaceId}/projects/${input.hostBotId}/workspace/${input.path}`;
    objects.set(sourceKey, { bytes, etag: "source-1", customMetadata: {}, contentType: "text/markdown" });
    const sourceHash = await sha256(bytes);
    const result = await copyGroupWorkspaceFile({ ...input, bucket, expectedSourceHash: sourceHash, expectedDestinationHash: null });
    expect(result).toMatchObject({ status: 201, data: { group_thread_id: "group-a", path: "reports/summary.md", size: bytes.length, sha256: sourceHash } });
    const published = objects.get(`spaces/${input.spaceId}/groups/${input.groupThreadId}/workspace/${input.path}`)!;
    expect(new TextDecoder().decode(published.bytes)).toBe("approved report");
    expect(published.customMetadata).toMatchObject({ sha256: sourceHash, publishedBy: "owner-a", sourceProjectId: "bot-a" });
    expect(published.contentType).toBe("text/markdown");
  });

  it("rejects stale source and destination hashes without overwriting group content", async () => {
    const { bucket, objects } = bucketFixture();
    const sourceKey = `spaces/${input.spaceId}/projects/${input.hostBotId}/workspace/${input.path}`;
    const destinationKey = `spaces/${input.spaceId}/groups/${input.groupThreadId}/workspace/${input.path}`;
    objects.set(sourceKey, { bytes: new TextEncoder().encode("source"), etag: "source", customMetadata: {} });
    objects.set(destinationKey, { bytes: new TextEncoder().encode("shared"), etag: "dest", customMetadata: {} });
    const result = await copyGroupWorkspaceFile({ ...input, bucket, expectedSourceHash: "0".repeat(64), expectedDestinationHash: "1".repeat(64) });
    expect(result).toMatchObject({ status: 409, error_code: "group_publish_source_changed" });
    expect(new TextDecoder().decode(objects.get(destinationKey)!.bytes)).toBe("shared");
  });

  it("previews only safe bounded private files and reports the same-path group destination hash", async () => {
    const { bucket, objects } = bucketFixture();
    const privatePrefix = `spaces/${input.spaceId}/projects/${input.hostBotId}/workspace/`;
    const groupPrefix = `spaces/${input.spaceId}/groups/${input.groupThreadId}/workspace/`;
    const source = new TextEncoder().encode("owner source");
    const shared = new TextEncoder().encode("old shared copy");
    objects.set(`${privatePrefix}notes/brief.md`, { bytes: source, etag: "source", customMetadata: {} });
    objects.set(`${privatePrefix}.env`, { bytes: new TextEncoder().encode("secret"), etag: "secret", customMetadata: {} });
    objects.set(`${privatePrefix}node_modules/pkg.js`, { bytes: new TextEncoder().encode("build"), etag: "build", customMetadata: {} });
    objects.set(`${groupPrefix}notes/brief.md`, { bytes: shared, etag: "shared", customMetadata: {} });
    const candidates = await listGroupWorkspacePublishCandidates({ bucket, spaceId: input.spaceId, hostBotId: input.hostBotId, groupThreadId: input.groupThreadId });
    expect(candidates).toEqual({ candidates: [{ path: "notes/brief.md", size: source.length, source_hash: await sha256(source), destination_hash: await sha256(shared), destination_too_large: false }], truncated: false });
  });
});
