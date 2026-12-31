// D19.8.4 (T0-1): one trace id per request. withTrace(target, trace) stamps every service-binding
// fetch with a traceparent that keeps the trace id and mints a child span. traced(target) does the
// same with the trace of the current request or run.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  generateTraceId,
  parseTraceparent,
  traceparentFor,
  withTrace,
} from "../../packages/tracing/src/index.js";

const WORKERS = join(__dirname, "../../workers");
const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
const PARENT_SPAN = "00f067aa0ba902b7";
const INCOMING = `00-${TRACE}-${PARENT_SPAN}-01`;

function recordingTarget() {
  const seen: Request[] = [];
  return {
    seen,
    target: {
      async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
        seen.push(new Request(input as RequestInfo, init));
        return new Response("ok");
      },
    },
  };
}

describe("trace propagation helper (D19.8.4, T0-1)", () => {
  it("withTrace stamps the outgoing request with the same trace id and a new child span", async () => {
    const { target, seen } = recordingTarget();
    const traced = withTrace(target, { traceId: TRACE, sampled: true });
    await traced.fetch(new Request("https://spaces.internal/x"));
    const sent = parseTraceparent(seen[0]!.headers.get("traceparent"));
    expect(sent).not.toBeNull();
    expect(sent!.traceId).toBe(TRACE);
    expect(sent!.parentSpanId).not.toBe(PARENT_SPAN);
    expect(seen[0]!.headers.get("x-trace-id")).toBe(TRACE);
  });

  it("each outgoing call gets its own child span id", async () => {
    const { target, seen } = recordingTarget();
    const traced = withTrace(target, { traceId: TRACE });
    await traced.fetch("https://a.internal/one");
    await traced.fetch("https://a.internal/two");
    const a = parseTraceparent(seen[0]!.headers.get("traceparent"))!;
    const b = parseTraceparent(seen[1]!.headers.get("traceparent"))!;
    expect(a.parentSpanId).not.toBe(b.parentSpanId);
  });

  it("withTrace keeps the sampled flag of the trace it was given", async () => {
    const { target, seen } = recordingTarget();
    await withTrace(target, { traceId: TRACE, sampled: false }).fetch("https://a.internal/x");
    expect(parseTraceparent(seen[0]!.headers.get("traceparent"))!.sampled).toBe(false);
  });

  it("traceparentFor reuses a valid incoming trace id and mints a fresh one otherwise", () => {
    const incoming = new Request("https://router.internal/v1/chat", { headers: { traceparent: INCOMING } });
    expect(traceparentFor(incoming).traceId).toBe(TRACE);
    const none = traceparentFor(new Request("https://router.internal/v1/chat"));
    expect(none.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(none.traceId).not.toBe(TRACE);
    const junk = traceparentFor(new Request("https://router.internal/", { headers: { traceparent: "00-zz-zz-01" } }));
    expect(junk.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(junk.traceId).not.toBe(generateTraceId());
  });

  it("withTrace does not overwrite a traceparent the caller already set", async () => {
    const { target, seen } = recordingTarget();
    const explicit = `00-${"a".repeat(32)}-${"b".repeat(16)}-01`;
    await withTrace(target, { traceId: TRACE }).fetch(new Request("https://a.internal/x", { headers: { traceparent: explicit } }));
    expect(seen[0]!.headers.get("traceparent")).toBe(explicit);
  });
});

// ── Lint ───────────────────────────────────────────────────────────────────────
// Every `.fetch(` in Worker source must be on traced(target) or withTrace(target, trace). The exempt
// receivers are not service bindings or Durable Object stubs.
const EXEMPT_RECEIVERS = new Set([
  "globalThis", // third-party HTTP
  "this", // the same object
  "super",
  "app", // in-process Hono routing
  "agentPortRoutes",
  "port", // container TCP port
  "getTcpPort()",
  "STATE", // generated conformance guest source, inside a template string
]);

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (full.endsWith(".ts") && !full.endsWith(".test.ts") && full.includes("/src/")) out.push(full);
  }
  return out;
}

/** The receiver of the `.fetch(` whose dot is at `dot`: "name", or "name()" for a call result. */
function receiverBefore(text: string, dot: number): string {
  let end = dot;
  while (end > 0 && /[\s!?]/.test(text[end - 1]!)) end--;
  let call = "";
  if (text[end - 1] === ")") {
    for (let depth = 0; end > 0; ) {
      const char = text[--end];
      if (char === ")") depth++;
      else if (char === "(" && --depth === 0) break;
    }
    call = "()";
  }
  let start = end;
  while (start > 0 && /[A-Za-z0-9_$]/.test(text[start - 1]!)) start--;
  return text.slice(start, end) + call;
}

/** `(env.X && traced(env.X))?.fetch(`: the optional form for a binding that may be absent. */
function guardedByTraced(text: string, dot: number): boolean {
  return /&& traced\([\w.]+\)\)$/.test(text.slice(Math.max(0, dot - 120), dot));
}

/** Code with comments and string contents blanked, so generated guest source is not scanned. */
function codeOnly(source: string): string {
  return source.replace(
    /\/\*[\s\S]*?\*\/|(?<![:\\])\/\/[^\n]*|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g,
    (match) => match.replace(/[^\n]/g, " "),
  );
}

describe("service-binding and Durable Object fetches carry the trace (D19.8.4, T0-1 lint)", () => {
  it("no Worker source file has an untraced internal fetch", () => {
    const untraced: string[] = [];
    for (const file of sourceFiles(WORKERS)) {
      const code = codeOnly(readFileSync(file, "utf8"));
      for (const hit of code.matchAll(/\??\.fetch\(/g)) {
        const receiver = receiverBefore(code, hit.index);
        if (receiver === "traced()" || receiver === "withTrace()" || guardedByTraced(code, hit.index) || EXEMPT_RECEIVERS.has(receiver)) continue;
        untraced.push(`${relative(join(__dirname, "../.."), file)}:${code.slice(0, hit.index).split("\n").length} ${receiver}`);
      }
    }
    expect(untraced).toEqual([]);
  });
});
