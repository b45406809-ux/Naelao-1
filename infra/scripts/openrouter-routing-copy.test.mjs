import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const canonicalPath = new URL("../../packages/billing-core/src/openrouter-plan-catalog.ts", import.meta.url);
const probePath = new URL("../../scripts/openrouter-routing-probe.mjs", import.meta.url);

function arrayAfter(source, marker) {
  const offset = source.indexOf(marker);
  assert.notEqual(offset, -1, `expected routing declaration: ${marker}`);
  const start = source.indexOf("[", offset + marker.length);
  const end = source.indexOf("]", start);
  assert.ok(start >= 0 && end > start, `expected bounded array after ${marker}`);
  return JSON.parse(`[${source.slice(start + 1, end)}]`);
}

test("standalone routing benchmark stays aligned with billing-core quantizations", async () => {
  const [canonical, probe] = await Promise.all([readFile(canonicalPath, "utf8"), readFile(probePath, "utf8")]);
  assert.deepEqual(
    arrayAfter(probe, "const NO_4BIT = "),
    arrayAfter(canonical, "quantizations: Object.freeze("),
  );
});
