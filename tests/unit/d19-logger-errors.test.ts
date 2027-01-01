// D19.8.9 (ruling R-D19-1): worker error logs go through the @naelao/logger PII scrubber.
import { readFileSync, readdirSync } from "node:fs";
import { inspect } from "node:util";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { errorResponse, internalError } from "../../packages/http/src/errors.js";

const EMAIL = "jane.doe@example.com";
const TOKEN = "abcDEF123456.tokenPart-xyz";

function capture() {
  const lines: string[] = [];
  for (const method of ["error", "warn", "log", "info", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(args.map((a) => (typeof a === "string" ? a : inspect(a, { depth: 10 }))).join(" "));
    });
  }
  return lines;
}

afterEach(() => vi.restoreAllMocks());

describe("errorResponse logging", () => {
  const message = `lookup for ${EMAIL} failed: Authorization: Bearer ${TOKEN}`;

  it.each([
    ["unhandled Error", () => new Error(message)],
    ["server HttpError", () => internalError(message)],
    ["thrown string", () => message],
    ["thrown object", () => ({ email: EMAIL, header: `Bearer ${TOKEN}` })],
  ])("never prints an email or bearer token: %s", (_label, make) => {
    const lines = capture();
    errorResponse(make(), "req-1");
    const output = lines.join("\n");
    expect(output).toContain("req-1");
    expect(output).not.toContain(EMAIL);
    expect(output).not.toContain(TOKEN);
  });

  it("keeps enough to debug an unhandled error", () => {
    const lines = capture();
    errorResponse(new TypeError("boom in step 2"), "req-2");
    const output = lines.join("\n");
    expect(output).toContain("TypeError");
    // The message is left out: it can quote what a person wrote. The name and the stack say where it broke.
    expect(output).not.toContain("boom in step 2");
    expect(output).toContain("d19-logger-errors");
  });
});

// Ratchet: raw `console.error(..., err)` skips the scrubber. The counts below are the debt that existed when
// the logger was adopted. They may only go down; lower them when you convert a call.
const BASELINE: Record<string, number> = {
  "workers/admin/src/index.ts": 2,
  "workers/agents/src/index.ts": 1,
  "workers/analytics/src/index.ts": 1,
  "workers/billing/src/index.ts": 1,
  "workers/mcp-hub/src/index.ts": 2,
  "workers/notifications/src/index.ts": 1,
  "workers/provisioner/src/cleanup-outbox.ts": 2,
  "workers/provisioner/src/index.ts": 2,
  "workers/provisioner/src/queue-message-handler.ts": 1,
  "workers/spaces/src/do/SpaceDO.ts": 1,
  "workers/spaces/src/index.ts": 2,
  "workers/workflows/src/queue-consumer.ts": 1,
};

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** Arguments of each `console.error(` call, split at top-level commas. Strings and templates are skipped. */
export function consoleErrorCalls(source: string): string[][] {
  const calls: string[][] = [];
  for (const match of source.matchAll(/console\.error\(/g)) {
    const args: string[] = [];
    let depth = 0;
    let quote = "";
    let current = "";
    for (let i = match.index + match[0].length; i < source.length; i++) {
      const ch = source[i]!;
      if (quote) {
        if (ch === "\\") current += source[i++];
        else if (ch === quote) quote = "";
        current += source[i] ?? "";
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") quote = ch;
      else if (ch === "(" || ch === "[" || ch === "{") depth++;
      else if (ch === ")" || ch === "]" || ch === "}") {
        if (depth === 0) break;
        depth--;
      } else if (ch === "," && depth === 0) {
        args.push(current.trim());
        current = "";
        continue;
      }
      current += ch;
    }
    args.push(current.trim());
    calls.push(args.filter(Boolean));
  }
  return calls;
}

const RAW_ERROR = /^(e|ex|err|error|cause)$/;
const rawCount = (source: string) => consoleErrorCalls(source).filter((args) => args.some((a) => RAW_ERROR.test(a))).length;

function sourceFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return ["node_modules", "dist", ".wrangler"].includes(entry.name) ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("raw console.error ratchet", () => {
  it("detects the raw form, including across lines", () => {
    expect(rawCount('console.error("x:", err);')).toBe(1);
    expect(rawCount("console.error(\n  `failed (${a}, b)`,\n  error,\n);")).toBe(1);
    expect(rawCount('console.error("err", { name: err.name });')).toBe(0);
  });

  it("adds no new raw console.error(..., err) in worker or http package source", () => {
    const files = [
      ...readdirSync(join(ROOT, "workers")).flatMap((w) => {
        try { return sourceFiles(`workers/${w}/src`); } catch { return []; }
      }),
      ...sourceFiles("packages/http/src"),
    ];
    const grown = files.flatMap((file) => {
      const count = rawCount(readFileSync(join(ROOT, file), "utf8"));
      return count > (BASELINE[file] ?? 0) ? [`${file}: ${count} (allowed ${BASELINE[file] ?? 0}); use createLogger from @naelao/logger`] : [];
    });
    expect(grown).toEqual([]);
  });
});
