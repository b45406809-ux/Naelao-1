// D22.M5.1 / D22.W9: gzip size budget for the embeddable <naelao-chat> bundle. Run with `npm run size` in apps/widget.
// Exit code 1 when the minified IIFE bundle, gzipped at level 9, exceeds the budget.
import { build } from "esbuild";
import { gzipSync } from "node:zlib";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const WIDGET_GZ_BUDGET_BYTES = 10 * 1024;

const here = dirname(fileURLToPath(import.meta.url));

export async function measureWidgetGzipBytes() {
  const result = await build({
    entryPoints: [join(here, "..", "src", "naelao-chat.ts")],
    bundle: true,
    minify: true,
    target: "es2020",
    format: "iife",
    write: false,
  });
  return gzipSync(result.outputFiles[0].contents, { level: 9 }).length;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const bytes = await measureWidgetGzipBytes();
  const line = `naelao-chat gzip ${bytes} B / budget ${WIDGET_GZ_BUDGET_BYTES} B`;
  if (bytes > WIDGET_GZ_BUDGET_BYTES) {
    console.error(`FAIL ${line}`);
    process.exit(1);
  }
  console.log(`ok ${line}`);
}
