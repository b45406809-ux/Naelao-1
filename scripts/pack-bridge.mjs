// Builds the publishable copy of @naelao/bridge. The workspace package imports another internal package that is not on
// npm, so the published one is bundled into two files with no dependencies. Argument: an empty output directory.
import { execFileSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, ".."), from = join(root, "packages/bridge"), out = resolve(process.argv[2]);
for (const entry of ["cli", "index"]) {
  execFileSync("npx", ["--yes", "esbuild@0.24.0", join(from, "src", `${entry}.ts`), "--bundle", "--platform=node", "--format=esm",
    `--outfile=${join(out, "dist", `${entry}.js`)}`, `--alias:@naelao/agent-sdk=${join(root, "packages/agent-sdk/src/tunnel-protocol.ts")}`,
    "--log-level=warning"], { stdio: "inherit" });
}
chmodSync(join(out, "dist/cli.js"), 0o755);
cpSync(join(from, "services"), join(out, "services"), { recursive: true });
cpSync(join(from, "README.md"), join(out, "README.md"));
const { name, version, description, type, engines, bin } = JSON.parse(readFileSync(join(from, "package.json"), "utf8"));
writeFileSync(join(out, "package.json"), JSON.stringify({ name, version, description, type, engines,
  // npm rewrites a leading "./" in bin paths and warns about it.
  bin: Object.fromEntries(Object.entries(bin).map(([command, path]) => [command, path.replace(/^\.\//, "")])),
  exports: { ".": "./dist/index.js" }, files: ["dist", "services"], publishConfig: { access: "public" } }, null, 2) + "\n");
