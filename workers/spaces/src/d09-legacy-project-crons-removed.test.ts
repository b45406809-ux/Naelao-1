import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// D09.8.14 (T0-64): the legacy project-crons route and registerProjectCron are removed. The
// scheduled-job revision API (D09.8.6) is the only way to create project automation.
const indexSource = readFileSync(join(__dirname, "index.ts"), "utf8");
const spaceDoSource = readFileSync(join(__dirname, "do/SpaceDO.ts"), "utf8");

describe("legacy project-crons removal (D09.8.14 / T0-64)", () => {
  it("the spaces worker no longer routes POST /spaces/:spaceId/project-crons", () => {
    expect(indexSource).not.toMatch(/project-crons/);
  });

  it("SpaceDO no longer exposes /internal/project-crons or registerProjectCron", () => {
    expect(spaceDoSource).not.toMatch(/\/internal\/project-crons/);
    expect(spaceDoSource).not.toMatch(/registerProjectCron/);
  });
});
