import { describe, expect, it } from "vitest";
import type { PrebuiltOpContext } from "./index.js";
import { projectShell } from "./project-shell.js";
import { r2Workspace } from "./r2-workspace.js";
import { decisionTools } from "../reasoner.js";

/** A bucket with just what the workspace reads and writes use. */
function bucket() {
  const files = new Map<string, { body: Uint8Array; etag: number; meta: Record<string, string> }>();
  let etag = 0;
  const object = (key: string) => {
    const file = files.get(key);
    return file && { key, etag: String(file.etag), httpEtag: `"${file.etag}"`, size: file.body.byteLength, customMetadata: file.meta, httpMetadata: {},
      arrayBuffer: async () => file.body.slice().buffer, text: async () => new TextDecoder().decode(file.body) };
  };
  return {
    files,
    async head(key: string) { return object(key) ?? null; },
    async get(key: string) { return object(key) ?? null; },
    async list({ prefix }: { prefix: string }) { return { objects: [...files.keys()].filter((key) => key.startsWith(prefix)).map((key) => object(key)!), truncated: false }; },
    async put(key: string, value: string | ArrayBuffer | Uint8Array, options?: { customMetadata?: Record<string, string>; onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string } }) {
      const current = files.get(key);
      if (options?.onlyIf?.etagDoesNotMatch === "*" && current) return null;
      if (options?.onlyIf?.etagMatches !== undefined && options.onlyIf.etagMatches !== String(current?.etag)) return null;
      const body = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value as ArrayBuffer);
      files.set(key, { body, etag: ++etag, meta: options?.customMetadata ?? {} });
      return object(key);
    },
    async delete(key: string) { files.delete(key); },
  };
}

const prefix = "spaces/s/groups/t/workspace/";
function context(access?: string) {
  const r2 = bucket();
  r2.files.set(`${prefix}notes.txt`, { body: new TextEncoder().encode("apple\nbanana\n"), etag: 0, meta: {} });
  const ctx = { env: { spaceId: "s", tenantId: "x", groupWorkspaceId: "t", projectShell: true, scriptsBucket: r2,
    ...(access ? { groupGuestFileAccess: access, assertGroupGuestAuthorityCurrent: async () => {} } : {}) } } as unknown as PrebuiltOpContext;
  const run = (command: string) => projectShell.operations["project.shell"]!({ command }, ctx) as Promise<{ stdout: string; stderr: string; saved?: string[]; not_saved?: string[]; not_removed?: string[] }>;
  const read = (path: string) => { const file = r2.files.get(prefix + path); return file && new TextDecoder().decode(file.body); };
  return { run, read, ctx };
}

describe("a Project's shell", () => {
  it("reads the Project's files and saves what a bot with full access changes", async () => {
    const { run, read } = context("full");
    expect((await run("grep -c an notes.txt")).stdout.trim()).toBe("1");
    const out = await run("sort -r notes.txt > sorted.txt && echo cherry >> notes.txt");
    expect(out.saved?.sort()).toEqual(["notes.txt", "sorted.txt"]);
    expect(read("sorted.txt")).toBe("banana\napple\n");
    expect(read("notes.txt")).toContain("cherry");
  });

  it("saves nothing for a bot that may only read", async () => {
    const { run, read } = context();
    const out = await run("echo x > new.txt; echo y >> notes.txt; rm notes.txt");
    expect(out.saved).toBeUndefined();
    expect(out).toHaveProperty("warning");
    expect(read("new.txt")).toBeUndefined();
    expect(read("notes.txt")).toBe("apple\nbanana\n");
  });

  it("only creates for an add-only bot, and never deletes", async () => {
    const { run, read } = context("shared_files_add_only");
    const out = await run("echo z > extra.txt; echo y >> notes.txt");
    expect(out.saved).toEqual(["extra.txt"]);
    expect(out.not_saved).toEqual(["notes.txt"]);
    expect(read("notes.txt")).toBe("apple\nbanana\n");
    expect((await context("full").run("rm notes.txt")).not_removed).toEqual(["notes.txt"]);
  });

  it("has no network and no platform commands", async () => {
    const { run } = context("full");
    for (const command of ["curl https://example.com", "naelao projects list", "python3 -c 1"]) {
      expect((await run(`${command}; echo rc=$?`)).stdout).toMatch(/rc=[1-9]/);
    }
  });

  it("is offered to a Project reply as a named tool", () => {
    expect(decisionTools(undefined, ["project.shell", "project.tasks"]).map((tool) => tool.name)).toContain("RunCommand");
    expect(decisionTools(undefined, []).map((tool) => tool.name)).not.toContain("RunCommand");
    expect(r2Workspace.operations["Glob"]).toBeDefined();
  });
});
