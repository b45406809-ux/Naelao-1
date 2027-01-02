import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";

// D22.W7: the Shell API client is split by domain under apps/shell/src/lib/api/, and lib/api.ts stays as a
// re-export barrel for one release so every existing "@/lib/api" import keeps working.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const LIB = join(ROOT, "apps/shell/src/lib");
const DOMAINS = ["core", "auth", "chats", "approvals", "projects", "threads", "spaces", "businesses", "knowledge", "runs", "billing", "shared-projects", "api-keys", "audit", "data-export", "import", "night-learning", "partner-clients"];

describe("D22.W7 shell API client split", () => {
  it("has one module per domain and no domain module above 1,500 lines", () => {
    for (const domain of DOMAINS) {
      const file = join(LIB, "api", `${domain}.ts`);
      expect(existsSync(file), domain).toBe(true);
      expect(readFileSync(file, "utf8").split("\n").length, domain).toBeLessThan(1500);
    }
  });

  it("lib/api.ts is a barrel that re-exports every domain module and nothing else", () => {
    const barrel = readFileSync(join(LIB, "api.ts"), "utf8");
    for (const domain of DOMAINS) expect(barrel).toContain(`export * from "./api/${domain}";`);
    const statements = barrel.split("\n").filter((line) => line.trim() && !line.startsWith("//"));
    expect(statements.every((line) => line.startsWith("export * from \"./api/"))).toBe(true);
  });

  it("no domain module is a directory-only leftover (every api/ file is listed)", () => {
    const files = readdirSync(join(LIB, "api")).filter((f) => statSync(join(LIB, "api", f)).isFile() && !f.endsWith(".test.ts"));
    expect(files.sort()).toEqual(DOMAINS.map((d) => `${d}.ts`).sort());
  });

  it("the moved wrappers keep their public names", () => {
    const barrel = DOMAINS.map((d) => readFileSync(join(LIB, "api", `${d}.ts`), "utf8")).join("\n");
    for (const name of ["apiFetch", "listWorkspaceFiles", "listWorkspaceFileHistory", "setBotPaused", "listBotOwnershipTransfers", "SessionCredentials", "ApiError"]) {
      expect(barrel, name).toMatch(new RegExp(`export (async )?(function|const|interface|class|type|\\{)[^\\n]*\\b${name}\\b|export \\{ ${name} \\}`));
    }
  });
});
