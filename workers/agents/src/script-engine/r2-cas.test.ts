import { describe, expect, it, vi } from "vitest";
import { deleteWorkspaceBytesCas, publishWorkspaceBytesCas, putTextCas, readBytesWithHash, readTextWithHash, R2CasConflictError, sha256Text } from "./r2-cas.js";

type Entry = { text: string; etag: string; customMetadata?: Record<string, string> };

function fakeBucket(initial: Record<string, Entry> = {}) {
  const entries = new Map(Object.entries(initial));
  let sequence = 0;
  return {
    entries,
    head: async (key: string) => {
      const entry = entries.get(key);
      return entry ? { etag: entry.etag, customMetadata: entry.customMetadata, size: entry.text.length } : null;
    },
    get: async (key: string) => {
      const entry = entries.get(key);
      return entry ? { text: async () => entry.text, arrayBuffer: async () => new TextEncoder().encode(entry.text).buffer } : null;
    },
    put: async (key: string, body: string | Uint8Array, options: Record<string, any>) => {
      const current = entries.get(key);
      if (options.onlyIf?.etagMatches && current?.etag !== options.onlyIf.etagMatches) return null;
      if (options.onlyIf?.etagDoesNotMatch === "*" && current) return null;
      const etag = `e${++sequence}`;
      entries.set(key, { text: typeof body === "string" ? body : new TextDecoder().decode(body), etag, customMetadata: options.customMetadata });
      return { etag };
    },
  } as unknown as R2Bucket;
}

describe("shared R2 compare-and-swap", () => {
  it("requires the caller's observed hash and writes metadata atomically", async () => {
    const bucket = fakeBucket();
    await expect(putTextCas(bucket, "journal", "first", null)).resolves.toEqual({ hash: await sha256Text("first") });
    const read = await readTextWithHash(bucket, "journal");
    expect(read?.text).toBe("first");
    await expect(putTextCas(bucket, "journal", "second", "stale")).rejects.toBeInstanceOf(R2CasConflictError);
    await expect(putTextCas(bucket, "journal", "second", read!.hash)).resolves.toEqual({ hash: await sha256Text("second") });
  });

  it("hashes legacy objects without metadata before accepting an upgrade", async () => {
    const bucket = fakeBucket({ legacy: { text: "old", etag: "legacy-etag" } });
    const observed = await readTextWithHash(bucket, "legacy");
    expect(observed?.hash).toBe(await sha256Text("old"));
    await expect(putTextCas(bucket, "legacy", "new", observed!.hash)).resolves.toEqual({ hash: await sha256Text("new") });
    expect((await bucket.head("legacy"))?.customMetadata?.sha256).toBe(await sha256Text("new"));
  });

  it("rejects an oversized R2 object from head metadata before downloading its body", async () => {
    const get = vi.fn(async () => null);
    const bucket = { head: async () => ({ size: 100, etag: "large" }), get } as unknown as R2Bucket;
    await expect(readBytesWithHash(bucket, "large", 10)).rejects.toThrow("r2_object_too_large");
    expect(get).not.toHaveBeenCalled();
  });

  it("validates workspace bytes before taking a lease or writing R2", async () => {
    const bucket = fakeBucket();
    let leaseRequested = false;
    await expect(publishWorkspaceBytesCas({
      runId: "run-1",
      validateWorkspaceMutation: async ({ key, bytes }) => {
        expect(key).toBe("workspace.json");
        expect(new TextDecoder().decode(bytes)).toBe('{"invalid":true}');
        throw new Error("human_intervention_required");
      },
      lockGateway: { acquire: async () => { leaseRequested = true; throw new Error("must not lease invalid bytes"); }, publishWorkspace: async () => ({}), release: async () => {} },
    }, bucket, "workspace.json", new TextEncoder().encode('{"invalid":true}'), null)).rejects.toThrow("human_intervention_required");
    expect(leaseRequested).toBe(false);
    expect(await bucket.head("workspace.json")).toBeNull();
  });

  it("routes isolated branch writes and deletes through the checked publisher", async () => {
    const bucket = fakeBucket();
    const publishWorkspaceChecked = vi.fn(async ({ bytes }: { bytes: Uint8Array | null }) => ({
      hash: bytes ? await sha256Text(new TextDecoder().decode(bytes)) : null,
      revision: 4,
      deleted: bytes === null,
    }));
    const env = { spaceId: "s", projectId: "p", workspaceManifestRead: async () => ({}), publishWorkspaceChecked };
    const key = "spaces/s/projects/p/workspace/branches/workers/agent-1/report.txt";
    const written = await publishWorkspaceBytesCas(env, bucket, key, new TextEncoder().encode("checked"), null);
    expect(written).toEqual({ hash: await sha256Text("checked"), etag: "revision:4" });
    expect(publishWorkspaceChecked).toHaveBeenLastCalledWith({ key, bytes: new TextEncoder().encode("checked"), expectedHash: null });
    await expect(deleteWorkspaceBytesCas(env, bucket, key, written.hash)).resolves.toEqual({ deleted: true, etag: "revision:4" });
    expect(publishWorkspaceChecked).toHaveBeenLastCalledWith({ key, bytes: null, expectedHash: written.hash });
    expect(bucket.entries.size).toBe(0);
  });

  it("fails closed when a legacy project-workspace writer has no mutation barrier", async () => {
    const bucket = fakeBucket();
    const env = { spaceId: "s", projectId: "p" };
    const key = "spaces/s/projects/p/workspace/branches/workers/agent-1/report.txt";
    const bytes = new TextEncoder().encode("legacy");

    await expect(publishWorkspaceBytesCas(env, bucket, key, bytes, null))
      .rejects.toThrow("workspace_project_mutation_barrier_unavailable");
    await expect(deleteWorkspaceBytesCas(env, bucket, key, null))
      .rejects.toThrow("workspace_project_mutation_barrier_unavailable");
    expect(bucket.entries.size).toBe(0);
  });

  it("rejects a project workspace key outside the writer's authorized scope", async () => {
    const bucket = fakeBucket();
    const publishWorkspaceChecked = vi.fn(async () => ({ hash: "a".repeat(64), revision: 1, deleted: false }));
    const env = { spaceId: "s", projectId: "p", publishWorkspaceChecked };
    const key = "spaces/s/projects/other/workspace/file.txt";

    await expect(publishWorkspaceBytesCas(env, bucket, key, new TextEncoder().encode("cross-project"), null))
      .rejects.toThrow("workspace_project_scope_mismatch");
    expect(publishWorkspaceChecked).not.toHaveBeenCalled();
    expect(bucket.entries.size).toBe(0);
  });

  it("holds the project mutation barrier around a legacy workspace CAS", async () => {
    const bucket = fakeBucket();
    const calls: string[] = [];
    const env = {
      spaceId: "s", projectId: "p",
      withProjectWorkspaceMutation: async <T>(operation: () => Promise<T>) => {
        calls.push("acquire");
        try { return await operation(); }
        finally { calls.push("release"); }
      },
    };
    const key = "spaces/s/projects/p/workspace/branches/workers/agent-1/report.txt";

    await publishWorkspaceBytesCas(env, bucket, key, new TextEncoder().encode("legacy"), null);
    expect(calls).toEqual(["acquire", "release"]);
    expect(bucket.entries.has(key)).toBe(true);
  });

  it("allows shared_files guests to create only new files in the verified group prefix", async () => {
    const bucket = fakeBucket();
    const key = "spaces/s/groups/g/workspace/notes/summary.md";
    const publishWorkspaceChecked = vi.fn(async () => ({ hash: "a".repeat(64), revision: 1, deleted: false }));
    const assertGroupGuestAuthorityCurrent = vi.fn(async () => undefined);
    const env = { spaceId: "s", projectId: "guest-bot", groupWorkspaceId: "g",
      groupGuestFileAccess: "shared_files_add_only" as const, publishWorkspaceChecked, assertGroupGuestAuthorityCurrent };

    await expect(publishWorkspaceBytesCas(env, bucket, key, new TextEncoder().encode("shared"), null))
      .resolves.toMatchObject({ hash: await sha256Text("shared") });
    expect(assertGroupGuestAuthorityCurrent).toHaveBeenCalledOnce();
    expect((await bucket.head(key))?.customMetadata?.sha256).toBe(await sha256Text("shared"));
    // Group files are an R2 projection, never a branch in the guest bot's private workspace.
    expect(publishWorkspaceChecked).not.toHaveBeenCalled();
    await expect(publishWorkspaceBytesCas(env, bucket, key, new TextEncoder().encode("replace"), await sha256Text("shared")))
      .rejects.toThrow("group_guest_shared_files_create_only");
    await expect(deleteWorkspaceBytesCas(env, bucket, key, await sha256Text("shared")))
      .rejects.toThrow("group_guest_shared_files_create_only");
    await expect(publishWorkspaceBytesCas(env, bucket, "spaces/s/projects/guest-bot/workspace/private.md", new TextEncoder().encode("private"), null))
      .rejects.toThrow("group_guest_workspace_scope_mismatch");
    expect(bucket.entries.size).toBe(1);
  });

  it("allows edit_named_target guests to update only their accepted target and rechecks before each mutation", async () => {
    const bucket = fakeBucket({
      "spaces/s/groups/g/workspace/website/homepage/index.html": { text: "old", etag: "e0" },
      "spaces/s/groups/g/workspace/website/other.html": { text: "other", etag: "e1" },
    });
    const assertGroupGuestAuthorityCurrent = vi.fn(async () => undefined);
    const env = { spaceId: "s", groupWorkspaceId: "g", groupGuestTargetPath: "website/homepage",
      groupGuestFileAccess: "edit_named_target" as const, assertGroupGuestAuthorityCurrent };
    const key = "spaces/s/groups/g/workspace/website/homepage/index.html";
    const updated = await publishWorkspaceBytesCas(env, bucket, key, new TextEncoder().encode("new"), await sha256Text("old"));
    expect(updated.hash).toBe(await sha256Text("new"));
    expect(assertGroupGuestAuthorityCurrent).toHaveBeenCalledOnce();
    await expect(publishWorkspaceBytesCas(env, bucket, "spaces/s/groups/g/workspace/website/other.html", new TextEncoder().encode("no"), await sha256Text("other")))
      .rejects.toThrow("group_guest_named_target_scope_mismatch");
    await expect(deleteWorkspaceBytesCas(env, bucket, key, updated.hash)).rejects.toThrow("group_guest_named_target_operation_denied");
    expect(assertGroupGuestAuthorityCurrent).toHaveBeenCalledOnce();
    await expect(readTextWithHash(bucket, "spaces/s/groups/g/workspace/website/other.html")).resolves.toMatchObject({ text: "other" });
  });

  it("allows full guests to mutate and delete only inside the isolated group workspace", async () => {
    const bucket = fakeBucket();
    const assertGroupGuestAuthorityCurrent = vi.fn(async () => undefined);
    const env = { spaceId: "s", groupWorkspaceId: "g", groupGuestFileAccess: "full" as const, assertGroupGuestAuthorityCurrent };
    const key = "spaces/s/groups/g/workspace/website/index.html";
    const first = await publishWorkspaceBytesCas(env, bucket, key, new TextEncoder().encode("first"), null);
    const second = await publishWorkspaceBytesCas(env, bucket, key, new TextEncoder().encode("second"), first.hash);
    await expect(deleteWorkspaceBytesCas(env, bucket, key, second.hash)).resolves.toMatchObject({ deleted: true });
    await expect(publishWorkspaceBytesCas(env, bucket, "spaces/s/projects/private-bot/workspace/secret.txt", new TextEncoder().encode("no"), null))
      .rejects.toThrow("group_guest_workspace_scope_mismatch");
    expect(assertGroupGuestAuthorityCurrent).toHaveBeenCalledTimes(3);
  });

  it("writes the one file outside the target that the owner approved, and nothing else", async () => {
    const bucket = fakeBucket();
    const env = { spaceId: "s", groupWorkspaceId: "g", groupGuestTargetPath: "website", groupGuestApprovedPath: "notes.md",
      groupGuestFileAccess: "edit_named_target" as const, assertGroupGuestAuthorityCurrent: vi.fn(async () => undefined) };
    const write = (path: string) => publishWorkspaceBytesCas(env, bucket, `spaces/s/groups/g/workspace/${path}`, new TextEncoder().encode("x"), null);
    await expect(write("notes.md")).resolves.toBeTruthy();
    await expect(write("other.md")).rejects.toThrow("group_guest_named_target_scope_mismatch");
  });

  it("keeps read_only guests and non-group keys denied at the CAS boundary", async () => {
    const bucket = fakeBucket();
    const env = { spaceId: "s", projectId: "guest-bot", groupWorkspaceId: "g", groupGuestFileAccess: "read_only" as const };
    await expect(publishWorkspaceBytesCas(env, bucket, "spaces/s/groups/g/workspace/new.txt", new TextEncoder().encode("no"), null))
      .rejects.toThrow("group_guest_workspace_read_only");
    await expect(deleteWorkspaceBytesCas(env, bucket, "spaces/s/groups/g/workspace/new.txt", null))
      .rejects.toThrow("group_guest_workspace_read_only");
    expect(bucket.entries.size).toBe(0);
  });

  it("fails closed if the group guest capability is not bound to a verified group id", async () => {
    const bucket = fakeBucket();
    await expect(publishWorkspaceBytesCas({ spaceId: "s", groupGuestFileAccess: "shared_files_add_only" }, bucket,
      "spaces/s/groups/g/workspace/new.txt", new TextEncoder().encode("no"), null))
      .rejects.toThrow("group_workspace_write_authority_missing");
    expect(bucket.entries.size).toBe(0);
  });

  it("fails closed when fresh guest authority cannot be revalidated at the mutation boundary", async () => {
    const bucket = fakeBucket();
    const env = { spaceId: "s", projectId: "guest-bot", groupWorkspaceId: "g",
      groupGuestFileAccess: "shared_files_add_only" as const };
    await expect(publishWorkspaceBytesCas(env, bucket, "spaces/s/groups/g/workspace/new.txt", new TextEncoder().encode("no"), null))
      .rejects.toThrow("group_guest_authority_revalidation_unavailable");
    expect(bucket.entries.size).toBe(0);
  });

  it("does not publish a group file after the owner revoked guest membership", async () => {
    const bucket = fakeBucket();
    const env = { spaceId: "s", projectId: "guest-bot", groupWorkspaceId: "g",
      groupGuestFileAccess: "shared_files_add_only" as const,
      assertGroupGuestAuthorityCurrent: async () => { throw new Error("group_authority_revoked"); } };
    await expect(publishWorkspaceBytesCas(env, bucket, "spaces/s/groups/g/workspace/new.txt", new TextEncoder().encode("no"), null))
      .rejects.toThrow("group_authority_revoked");
    expect(bucket.entries.size).toBe(0);
  });
});
