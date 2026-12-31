import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// D21-02 and D21-03 workflow lint (spec D21.M4.2, D21.M4.4). These read the workflow files as text, so they
// run without GitHub. A workflow that is not enabled (its file has no `on:` trigger) is skipped.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WORKFLOW_DIR = join(ROOT, ".github/workflows");

function workflows(): Array<{ name: string; text: string }> {
  return readdirSync(WORKFLOW_DIR)
    .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
    .map((name) => ({ name, text: readFileSync(join(WORKFLOW_DIR, name), "utf8") }))
    .filter(({ text }) => /^on:/m.test(text));
}

// A dispatch choice list that offers production: `options: [staging, production]` or a `- production` item.
const PRODUCTION_CHOICE = /options:\s*\[[^\]]*\bproduction\b[^\]]*\]|^\s*-\s*production\s*$/m;

describe("D21-02 production gate in enabled workflows", () => {
  it("deploy.yml offers no production choice in workflow_dispatch", () => {
    const deploy = workflows().find((w) => w.name === "deploy.yml");
    expect(deploy, "deploy.yml is enabled").toBeDefined();
    expect(PRODUCTION_CHOICE.test(deploy!.text)).toBe(false);
  });

  it("no enabled workflow offers production as a dispatch choice", () => {
    const offenders = workflows().filter((w) => PRODUCTION_CHOICE.test(w.text)).map((w) => w.name);
    expect(offenders).toEqual([]);
  });

  it("no push or tag starts a workflow that uses the production environment (owner, 2026-12-31)", () => {
    const offenders = workflows()
      .filter((w) => /^\s*environment:\s*(name:\s*)?production\b/m.test(w.text) && /^\s+(push|schedule):/m.test(w.text))
      .map((w) => w.name);
    expect(offenders).toEqual([]);
  });
});

describe("D21-03 no one-off reconcile literals in workflows", () => {
  it("no workflow passes a hard-coded expected lock owner", () => {
    const offenders = workflows().filter((w) => /--expected-lock-owner\b/.test(w.text)).map((w) => w.name);
    expect(offenders).toEqual([]);
  });

  it("no workflow hard-codes the failed run id of the one-off reconcile", () => {
    const offenders = workflows().filter((w) => /46462688813/.test(w.text)).map((w) => w.name);
    expect(offenders).toEqual([]);
  });

  it("no workflow keeps a one-off lock inspection of a named migration", () => {
    const offenders = workflows().filter((w) => /--inspect-(lock|migration)\b/.test(w.text)).map((w) => w.name);
    expect(offenders).toEqual([]);
  });
});
