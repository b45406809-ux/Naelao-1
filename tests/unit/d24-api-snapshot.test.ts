import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as clientSdk from "@naelao/client-sdk";

// D24.M2.2 / D24-07: public API snapshot for @naelao/client-sdk. Runtime exports and the client's public
// paths are compared with packages/client-sdk/api-snapshot.json. Removing a path needs a major version
// bump; adding one needs the snapshot refreshed in the same change. Type shapes are not covered here
// (API Extractor is not installed); see the report.

const PRIVATE_FIELDS = new Set(["config", "jwt"]);
const PRIVATE_HELPERS = new Set(["get", "post", "patch", "delete", "request", "attempt", "retryDelay", "withQuery", "parseResponse", "constructor"]);

export function publicSurface(): string[] {
  const client = clientSdk.createClient({ baseUrl: "https://api.example.invalid" }) as unknown as Record<string, unknown>;
  const paths = new Set<string>();
  for (const name of Object.keys(clientSdk).sort()) paths.add(`export:${name}`);
  const walk = (value: unknown, prefix: string, depth: number): void => {
    if (depth > 3 || typeof value !== "object" || value === null) return;
    for (const key of Object.keys(value)) {
      if (prefix === "" && (PRIVATE_HELPERS.has(key) || PRIVATE_FIELDS.has(key))) continue;
      const child = (value as Record<string, unknown>)[key];
      const path = prefix ? `${prefix}.${key}` : key;
      paths.add(typeof child === "function" ? `method:${path}` : `member:${path}`);
      walk(child, path, depth + 1);
    }
  };
  walk(client, "", 0);
  for (const name of Object.getOwnPropertyNames(clientSdk.NaelaoClient.prototype)) {
    if (!PRIVATE_HELPERS.has(name)) paths.add(`method:${name}`);
  }
  return [...paths].sort();
}

function major(version: string): number {
  return Number(version.split(".")[0]);
}

describe("client SDK public API snapshot (D24-07)", () => {
  it("matches the committed surface: additions are reviewed, removals need a major bump", () => {
    const snapshot = JSON.parse(readFileSync(new URL("../../packages/client-sdk/api-snapshot.json", import.meta.url), "utf8")) as { version: string; paths: string[] };
    const pkg = JSON.parse(readFileSync(new URL("../../packages/client-sdk/package.json", import.meta.url), "utf8")) as { version: string };
    const current = publicSurface();
    const added = current.filter((path) => !snapshot.paths.includes(path));
    const removed = snapshot.paths.filter((path) => !current.includes(path));
    if (removed.length > 0) expect(major(pkg.version), `removed: ${removed.join(", ")}`).toBeGreaterThan(major(snapshot.version));
    expect(added, "refresh packages/client-sdk/api-snapshot.json in the same change").toEqual([]);
  });
});
