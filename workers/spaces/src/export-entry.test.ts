import { describe, expect, it } from "vitest";
import { readExportEntry } from "./index.js";

const KEY = `workspace-v1/t/s/p/global/content/${"a".repeat(64)}`;
const agents = { fetch: async () => Response.json({ canonical: true, head: { branch: "main", revision: 1, updatedAt: "2026-12-27T00:00:00Z" }, entries: [{ path: "check.js", objectKey: KEY, size: 3, sha256: "a".repeat(64), executable: false }] }) };
const env = { UNIFIED_WORKSPACE_ENABLED: "true", PLATFORM_SECRET: "test-secret-0123456789abcdef0123456789", AGENTS_WORKER: agents,
  SCRIPTS_R2: { get: async (key: string) => key === KEY ? { size: 3, text: async () => "run" } : null } };
const scope = { tenantId: "t", spaceId: "s", projectId: "p" };

describe("the file a template author names for its test suite", () => {
  it("is read from the project's current files", async () => {
    await expect(readExportEntry(env as never, scope, "/workspace/check.js")).resolves.toBe("run");
  });
  it("is nothing for a missing file, another kind of file or a path outside the workspace", async () => {
    for (const entry of ["/workspace/other.js", "/workspace/notes.txt", "/workspace/../check.js", "/etc/check.js"]) {
      await expect(readExportEntry(env as never, scope, entry)).resolves.toBeUndefined();
    }
  });
});
