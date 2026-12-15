import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { generateCompanyFixture } from "./gen-company.mjs";

const smallCounts = { members: 4, bots: 5, groups: 2, jobs: 6, usageRows: 20, files: 8 };

test("company profile emits deterministic JSONL with linked synthetic resources", async () => {
  const directory = await mkdtemp(join(tmpdir(), "naelao-company-fixture-"));
  try {
    const first = await generateCompanyFixture({ seed: 7, counts: smallCounts, outputDirectory: join(directory, "first") });
    const second = await generateCompanyFixture({ seed: 7, counts: smallCounts, outputDirectory: join(directory, "second") });
    const [usage, repeatedUsage, manifestText, groupsText, jobsText] = await Promise.all([
      readFile(join(directory, "first", "usage-rows.jsonl"), "utf8"),
      readFile(join(directory, "second", "usage-rows.jsonl"), "utf8"),
      readFile(first.manifestPath, "utf8"),
      readFile(join(directory, "first", "groups.jsonl"), "utf8"),
      readFile(join(directory, "first", "scheduled-jobs.jsonl"), "utf8"),
    ]);
    assert.equal(usage, repeatedUsage);
    assert.equal(usage.trim().split("\n").length, 20);
    assert.equal(groupsText.trim().split("\n").length, 2);
    assert.equal(JSON.parse(manifestText).profile, "enterprise-12mo");
    assert.deepEqual(first.files.map((file) => file.rows), [1, 4, 5, 2, 6, 20, 8]);
    const group = JSON.parse(groupsText.trim().split("\n")[0]);
    assert.equal(group.space_id, "company-space");
    assert.equal(group.member_bot_ids.length, 2);
    const job = JSON.parse(jobsText.trim().split("\n")[0]);
    assert.equal(job.project_id, "bot-0001");
    assert.equal(job.enabled, false);
    assert.equal(job.cron_expression, "0 9 * * 1");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("company profile refuses relationships that cannot resolve to synthetic owners", async () => {
  const directory = await mkdtemp(join(tmpdir(), "naelao-company-invalid-"));
  try {
    await assert.rejects(generateCompanyFixture({ counts: { ...smallCounts, members: 0 }, outputDirectory: directory }), /qa_company_relationship_counts_invalid/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
