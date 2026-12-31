import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";

// D23-02: the repo uses no pull requests, so a push to the default branch that touches sites/** deploys a
// Pages preview branch. Production is a separate, manually dispatched workflow behind an environment gate.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (name: string) => {
  const path = join(ROOT, ".github/workflows", name);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};
const code = (wf: string) => wf.split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
const PREVIEW = code(read("sites-pages-preview.yml"));
const PROD = code(read("sites-pages-production.yml"));
const deploys = (wf: string) => wf.match(/wrangler@\S+ pages deploy[^\n]*(\\\n[^\n]*)*/g) ?? [];

describe("D23-02 sites Pages preview workflow", () => {
  it("triggers on pushes to the default branch that touch sites", () => {
    expect(PREVIEW).toMatch(/^on:\n  push:\n    branches:\n      - Mcbt5s-Backup-2\n    paths:\n      - "sites\/\*\*"/m);
    expect(PREVIEW).not.toMatch(/pull_request|workflow_dispatch/);
  });

  it("deploys both sites to the preview branch only", () => {
    const commands = deploys(PREVIEW);
    expect(commands).toHaveLength(2);
    for (const command of commands) expect(command).toMatch(/--branch=preview(\s|$)/);
    expect(PREVIEW).not.toMatch(/--branch=(?!preview)|environment: production/);
  });

  it("deploys naelao.com from sites/ so its Pages Functions are included, and intel without them", () => {
    expect(PREVIEW).toMatch(/working-directory: sites\n[\s\S]*?pages deploy naelao-com /);
    expect(PREVIEW).toMatch(/pages deploy sites\/intel /);
    expect(existsSync(join(ROOT, "functions"))).toBe(false);
  });

  it("skips cleanly when the token, account or project name is missing", () => {
    expect(PREVIEW.match(/::notice::[^\n]*skip/gi)).toHaveLength(2);
    expect(PREVIEW).not.toMatch(/exit 1/);
  });

  it("lints both sites before any deploy", () => {
    expect(PREVIEW).toMatch(/needs: \[lint\]/);
    expect(PREVIEW).toMatch(/d23-site-lint\.mjs sites\/naelao-com sites\/intel/);
  });
});

describe("D23-02 sites Pages production workflow", () => {
  it("runs only by manual dispatch", () => {
    expect(PROD).toMatch(/^on:\n  workflow_dispatch:/m);
    expect(PROD).not.toMatch(/^  (push|pull_request|schedule|workflow_run|workflow_call):/m);
  });

  it("gates the deploy job on an environment and a typed confirmation, on the default branch", () => {
    expect(PROD).toMatch(/environment: sites-production/);
    expect(PROD).toMatch(/inputs\.confirm == 'deploy-production'/);
    expect(PROD).toMatch(/github\.ref == 'refs\/heads\/Mcbt5s-Backup-2'/);
    expect(PROD).toMatch(/needs: \[lint\]/);
  });

  it("deploys to the Pages production branch", () => {
    const commands = deploys(PROD);
    expect(commands).toHaveLength(2);
    for (const command of commands) expect(command).toMatch(/--branch=main(\s|$)/);
  });
});
