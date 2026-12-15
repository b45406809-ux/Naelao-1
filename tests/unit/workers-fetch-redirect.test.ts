// workerd rejects fetch/Request `redirect: "error"` ("must be one of follow or manual"), so every
// such call threw in production while passing in Node-based tests (OpenRouter catalog, entitlement,
// OAuth, notifications, billing...). Use `redirect: "manual"` and treat 3xx as failure instead.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|js|mjs)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

describe("Workers fetch redirect mode", () => {
  it('never uses redirect: "error" in Worker or package source (bridge is a Node CLI, where it is valid)', () => {
    const files = [...walk(join(ROOT, "workers")), ...walk(join(ROOT, "packages"))];
    const offenders = files.filter((f) => !f.includes(`${join("packages", "bridge")}`) && /redirect\s*:\s*["']error["']/.test(readFileSync(f, "utf8")));
    expect(offenders.map((f) => f.slice(ROOT.length + 1))).toEqual([]);
  });
});
