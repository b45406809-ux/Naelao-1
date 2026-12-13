import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readFileSync } from "node:fs";
import { readEnvFile, runCase, validateActions } from "./journey-adapter-staging.mjs";

test("validateActions accepts the vocabulary and rejects unknown or incomplete steps", () => {
  assert.equal(validateActions([{ do: "persona", name: "owner_a" }, { do: "goto", path: "/" }]), null);
  assert.equal(validateActions([]), "actions_missing");
  assert.equal(validateActions([{ do: "teleport" }]), "action_0_unknown");
  assert.equal(validateActions([{ do: "fill", selector: "#x" }]), "action_0_fill_value_missing");
  assert.equal(validateActions([{ do: "goto", path: "https://evil.example" }]), "action_0_goto_path_invalid");
  assert.equal(validateActions([{ do: "persona", name: "admin" }]), "action_0_persona_unknown");
});

test("a case without actions is blocked with its recorded owning wave", async () => {
  const out = await runCase({ journey: { id: "J9" }, case: { id: "J9.1", requires: { wave: "W7", reason: "dash account" } } });
  assert.equal(out.status, "blocked");
  assert.match(out.error, /W7: dash account/);
});

test("an invalid action list fails locally without launching a browser", async () => {
  const out = await runCase({ journey: { id: "J1" }, case: { id: "J1.x", actions: [{ do: "nope" }] } });
  assert.deepEqual([out.status, out.evidence, out.error], ["failed", "local", "action_0_unknown"]);
});

test("readEnvFile parses KEY=value lines only", () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-env-"));
  const file = join(dir, "env");
  writeFileSync(file, "# comment\nQA_A=1\nlower=no\nQA_B=x=y\n");
  assert.deepEqual(readEnvFile(file), { QA_A: "1", QA_B: "x=y" });
  assert.deepEqual(readEnvFile(join(dir, "missing")), {});
});

test("every register case has actions or a recorded owning-wave dependency", () => {
  const register = JSON.parse(readFileSync("docs/quality/journeys.json", "utf8"));
  for (const journey of register.journeys) for (const item of journey.cases) {
    if (item.actions) assert.equal(validateActions(item.actions), null, item.id);
    else assert.match(item.requires?.wave ?? "", /^W[0-9]$/, item.id);
  }
});
