import assert from "node:assert/strict";
import { test } from "node:test";
import { consentedDiscovery } from "../src/runtime.mjs";

test("a connection keeps the shell consent given at sign-up", () => {
  assert.deepEqual(consentedDiscovery({ roots: [], commands: [], sandboxedShell: true, sandboxImage: "img@sha256:x", inference: false }),
    { allowInference: false, inferenceUrl: undefined, allowSandboxedShell: true, containerImage: "img@sha256:x" });
  assert.equal(consentedDiscovery({ inference: false }).allowSandboxedShell, false);
});
