import { describe, expect, it } from "vitest";
import { RepositoryDO } from "./RepositoryDO.js";

const MiB = 1024 * 1024;
const headers = { "content-type": "application/json", "x-repository-scope": JSON.stringify({ tenantId: "t", spaceId: "s", projectId: "p" }) };
const metadata = { agent_role: "builder", user_goal: "g", task_id: "k1", rationale: "r", thread_id: "h1", tool_turn_id: "u1" };
const prefix = "spaces/s/projects/p/workspace/";

function setup() {
  const storage = new Map<string, unknown>();
  const objects = new Map<string, Uint8Array>();
  const files = new Map<string, { bytes: Uint8Array; etag: string }>();
  const reads: string[] = [];
  const repo = new RepositoryDO({ storage: {
    get: async (key: string) => structuredClone(storage.get(key)),
    put: async (key: string, value: unknown) => { storage.set(key, structuredClone(value)); },
  } } as never, {
    REPOSITORY_OBJECTS: {
      head: async (key: string) => objects.has(key),
      put: async (key: string, value: Uint8Array | string) => { objects.set(key, typeof value === "string" ? new TextEncoder().encode(value) : value); },
      get: async (key: string) => { const bytes = objects.get(key); return bytes ? { arrayBuffer: async () => bytes.slice().buffer } : null; },
      list: async () => ({ objects: [], truncated: false }),
      delete: async () => {},
    } as unknown as R2Bucket,
    WORKSPACE_R2: {
      list: async () => ({ truncated: false, objects: [...files].map(([name, file]) => ({ key: prefix + name, size: file.bytes.byteLength, etag: file.etag })) }),
      get: async (key: string) => { reads.push(key.slice(prefix.length)); const file = files.get(key.slice(prefix.length)); return file ? { etag: file.etag, arrayBuffer: async () => file.bytes.slice().buffer } : null; },
      head: async (key: string) => files.get(key.slice(prefix.length)) ?? null,
    } as unknown as R2Bucket,
  } as never);
  const call = async (path: string, body: unknown = {}) => {
    const response = await repo.fetch(new Request(`http://repo/${path}`, { method: "POST", headers, body: JSON.stringify(body) }));
    return { status: response.status, json: await response.json() as Record<string, unknown> };
  };
  const write = (name: string, size: number, etag: string) => files.set(name, { bytes: new Uint8Array(size).fill(etag.charCodeAt(0)), etag });
  return { call, write, files, reads };
}

describe("reconciling a project larger than one pass used to allow", () => {
  it("syncs more than 24 MiB in batches, then reads only what changed", async () => {
    const { call, write, files, reads } = setup();
    for (let n = 0; n < 5; n++) write(`big-${n}.bin`, 7 * MiB, `a${n}`);
    write("small.txt", 10, "a9");
    expect((await call("init")).status).toBe(200);

    const first = await call("reconcile", { branch: "main", metadata });
    expect(first).toMatchObject({ status: 200, json: { reconciled: true, changed: 6 } });

    reads.length = 0;
    const second = await call("reconcile", { branch: "main", metadata });
    expect(second).toMatchObject({ status: 200, json: { changed: 0, commit_id: first.json.commit_id } });
    expect(reads).toEqual([]);

    write("small.txt", 12, "b1");
    files.delete("big-0.bin");
    const third = await call("reconcile", { branch: "main", metadata });
    expect(third).toMatchObject({ status: 200, json: { changed: 2 } });
    expect(reads).toEqual(["small.txt"]);
  }, 60_000);

  it("leaves a file too large for one commit out instead of failing", async () => {
    const { call, write } = setup();
    write("huge.bin", 25 * MiB, "a0");
    write("small.txt", 10, "a1");
    await call("init");
    expect(await call("reconcile", { branch: "main", metadata })).toMatchObject({ status: 200, json: { changed: 1, skipped: 1 } });
  }, 60_000);
});
