import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A migration added without a manifest entry makes the staging release fail closed ("absent from manifest").
describe("release schema manifest", () => {
  const manifest = JSON.parse(readFileSync("infra/release/schema-manifest.json", "utf8")) as {
    requiredSchemaVersion: string;
    migrations: { filename: string; sha256: string }[];
  };
  const files = readdirSync("infra/migrations").filter((f) => f.endsWith(".sql")).sort();

  it("lists every migration file with its current digest", () => {
    expect(manifest.migrations.map((m) => m.filename)).toEqual(files);
    for (const m of manifest.migrations) {
      const digest = createHash("sha256").update(readFileSync(`infra/migrations/${m.filename}`)).digest("hex");
      expect(digest, m.filename).toBe(m.sha256);
    }
  });

  it("requires the newest migration in both manifests", () => {
    expect(`${manifest.requiredSchemaVersion}.sql`).toBe(files[files.length - 1]);
    expect(readFileSync("infra/release/deployment-manifest.json", "utf8")).toContain(manifest.requiredSchemaVersion);
  });
});
