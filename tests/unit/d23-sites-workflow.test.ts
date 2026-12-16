import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

// D23-02 (preview only): the Pages workflow for sites/* deploys previews on pull requests and never
// targets the production branch. Production deploy stays owner-gated and is not in this file.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WF = readFileSync(join(ROOT, ".github/workflows/sites-pages-preview.yml"), "utf8");
const WF_CODE = WF.split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");

describe("D23-02 sites Pages preview workflow", () => {
  it("triggers only on pull requests that touch sites", () => {
    expect(WF).toMatch(/^on:\n  pull_request:\n    paths:\n      - "sites\/\*\*"/m);
    expect(WF).not.toMatch(/^\s+push:/m);
  });

  it("deploys to a pr- branch alias, never to main or production", () => {
    expect(WF).toMatch(/--branch="pr-\$\{\{ github\.event\.pull_request\.number \}\}"/);
    expect(WF_CODE).not.toMatch(/--branch=main|--branch="main"|production/i);
  });

  it("skips fork pull requests so the Cloudflare token is not exposed", () => {
    expect(WF).toMatch(/if: github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
  });

  it("runs the site lint before any deploy", () => {
    expect(WF).toMatch(/needs: \[lint\]/);
    expect(WF).toMatch(/node infra\/scripts\/d23-site-lint\.mjs sites\/naelao-com/);
  });
});
