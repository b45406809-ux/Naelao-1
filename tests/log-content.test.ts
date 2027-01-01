/**
 * Server logs hold ids, names, statuses, counts and times, never what a person or a model wrote: no prompts,
 * messages, email text, tool inputs or results, addresses with their query, or error messages (which quote input).
 * This reads every console call in the workers and shared packages and fails on a value that is not one of those.
 * To log an error use `errorLabel(error)`, and `safePath(path)` for a path. Add to REVIEWED only a value that you
 * have checked cannot hold content.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { errorLabel, safePath } from "../packages/http/src/log-safe.js";
import { found, ROOT, unsafe } from "./log-content-scan.js";

describe("server logs hold no personal content", () => {
  it("writes only reviewed values", () => {
    const reviewed = new Set(JSON.parse(readFileSync(join(ROOT, "tests/log-content.reviewed.json"), "utf8")) as string[]);
    expect(found().filter((value) => !reviewed.has(value))).toEqual([]);
  }, 60_000); // reads every source file: over the 5 s default on a CI runner

  it("would fail on content", () => {
    for (const bad of ["console.log(goal)", "console.warn(`x ${error.message}`)", "console.log(JSON.stringify({ event: 'e', detail: step.detail }))",
      "console.error('failed', err)", "console.log({ url: request.url })"]) {
      expect(unsafe("x.ts", bad), bad).not.toEqual([]);
    }
  });

  it("keeps Cloudflare from logging whole addresses, in every environment of every worker", () => {
    for (const name of readdirSync(join(ROOT, "workers"))) {
      let config: string;
      try { config = readFileSync(join(ROOT, "workers", name, "wrangler.toml"), "utf8"); } catch { continue; }
      const environments = ["", ...new Set([...config.matchAll(/^\[+env\.([\w-]+)/gm)].map((match) => `env.${match[1]}.`))];
      for (const prefix of environments) {
        const table = config.split(`[${prefix}observability.logs]`)[1]?.split(/^\[/m)[0] ?? "";
        expect(table, `${name} ${prefix || "default"}`).toMatch(/^invocation_logs = false$/m);
      }
    }
  });

  it("labels a failure and a path without their content", () => {
    expect(errorLabel(new Error("made_up_address_blocked: https://x.test/secret"))).toBe("Error made_up_address_blocked");
    expect(errorLabel(new SyntaxError('Unexpected token in "my bank is Acme"'))).toBe("SyntaxError");
    expect(errorLabel("Dear Paul, the invoice is attached")).toBe("string");
    expect(safePath("/spaces/0b1c/files/Paul Moyo.pdf?q=salary")).toBe("/spaces/0b1c/files/*");
  });
});
