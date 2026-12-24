import { describe, expect, it } from "vitest";
import { verifyExtensionArtifactSet } from "./workflow-host.js";
import { workflowHash } from "./workflow-host.js";

describe("an installed extension's release check", () => {
  const prefix = "spaces/s/extensions/ext_a/1.0.0/";
  const files = new Map([[`${prefix}note.ts`, "compiled"], [`${prefix}.publisher-source/note.ts`, "original"]]);
  const bucket = {
    list: async () => ({ objects: [...files].map(([key, value]) => ({ key, size: value.length })), truncated: false }),
    get: async (key: string) => ({ size: files.get(key)!.length, text: async () => files.get(key)! }),
  } as unknown as R2Bucket;

  it("covers what runs, not the publisher's kept originals, and still catches a changed file", async () => {
    const input = { spaceId: "s", extensionId: "ext_a", version: "1.0.0", expectedSha256: await workflowHash(JSON.stringify([["./note.ts", "compiled"]])) };
    expect(await verifyExtensionArtifactSet(bucket, input)).toBe(true);
    files.set(`${prefix}note.ts`, "tampered");
    expect(await verifyExtensionArtifactSet(bucket, input)).toBe(false);
  });
});
