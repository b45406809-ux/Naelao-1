import { describe, expect, it } from "vitest";
import { addProjectFile, isWorkflowFileWrite } from "./project-file.js";

describe("P24.10 a Project workflow's file", () => {
  it("accepts only a plain relative path", () => {
    expect(isWorkflowFileWrite({ path: "out/notes.md", content: "x" })).toBe(true);
    for (const path of ["../notes.md", "/etc/passwd", ".avos/x", "a//b", ""]) expect(isWorkflowFileWrite({ path, content: "x" }), path).toBe(false);
  });

  it("adds a file once and never overwrites one", async () => {
    const files = new Map<string, Uint8Array>();
    const bucket = {
      head: async (key: string) => files.has(key) ? { etag: "e", customMetadata: {} } : null,
      get: async (key: string) => files.has(key) ? { etag: "e", customMetadata: {}, arrayBuffer: async () => files.get(key)!.slice().buffer } : null,
      put: async (key: string, bytes: Uint8Array) => { if (files.has(key)) return null; files.set(key, bytes); return { etag: "e" }; },
    } as unknown as R2Bucket;
    const write = (content: string) => addProjectFile(bucket, "p/", { path: "notes.md", content });
    expect((await write("one")).status).toBe(200);
    expect((await write("one")).status).toBe(200); // the same step again
    expect((await write("two")).status).toBe(409);
    expect(new TextDecoder().decode(files.get("p/notes.md"))).toBe("one");
  });
});
