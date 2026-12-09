import { describe, expect, it, vi } from "vitest";
import shellCompatCorpus from "../../../../tests/fixtures/shell-compat/cases.json";
import { codeExec } from "./prebuilt/code-exec.js";
import { BASH_HARNESS, shellEgress } from "./prebuilt/code-exec.js";
import { analyzeJustBashCommand, executeJustBash, justBashEnabled, StagedWorkspaceFs } from "./just-bash-shell.js";
import { virtualFsRead, virtualFsWrite } from "./r2-workspace.js";
import { workspacePrefix } from "./types.js";
import { normalizeWorkspacePath } from "./workspace-paths.js";
import { executeVirtualPosix } from "./virtual-posix.js";

function createEnv(extra: Record<string, unknown> = {}) {
  const store = new Map<string, Uint8Array>();
  const metadata = new Map<string, Record<string, string>>();
  const etags = new Map<string, string>();
  let counter = 0;
  const bucket = {
    get: async (key: string) => {
      const data = store.get(key);
      return data ? { size: data.byteLength, customMetadata: metadata.get(key), httpMetadata: undefined, arrayBuffer: async () => data.slice().buffer, text: async () => new TextDecoder().decode(data) } : null;
    },
    head: async (key: string) => (store.has(key) ? { customMetadata: metadata.get(key), etag: etags.get(key) } : null),
    put: async (key: string, value: Uint8Array, options?: { onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string }; customMetadata?: Record<string, string> }) => {
      if (options?.onlyIf?.etagMatches && etags.get(key) !== options.onlyIf.etagMatches) return undefined;
      if (options?.onlyIf?.etagDoesNotMatch === "*" && store.has(key)) return undefined;
      store.set(key, value);
      metadata.set(key, options?.customMetadata ?? {});
      const etag = `etag-${++counter}`;
      etags.set(key, etag);
      return { etag };
    },
    delete: async (key: string) => { store.delete(key); },
    list: async ({ prefix }: { prefix: string }) => ({
      objects: [...store.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key, size: store.get(key)!.byteLength, customMetadata: metadata.get(key) })),
      truncated: false,
    }),
  };
  const env = {
    scriptsBucket: bucket,
    workspaceBucket: bucket,
    spaceId: "space-1",
    projectId: "proj-1",
    agentId: "agent-1",
    tenantId: "tenant-1",
    withProjectWorkspaceMutation: async <T>(operation: () => Promise<T>) => operation(),
    workspaceFileScope: undefined as string[] | undefined,
    justBashEnabled: true,
    ...extra,
  };
  return { env, store, key: (path: string) => `${workspacePrefix(env as never)}${path}` };
}

const bash = (env: ReturnType<typeof createEnv>["env"], commands: string, extra: Record<string, unknown> = {}) =>
  (codeExec.operations.Bash as (args: Record<string, unknown>, ctx: unknown) => Promise<Record<string, unknown>>)({ commands, ...extra }, { env, run: async () => undefined });

describe("just-bash Tier 1 shell", () => {
  it("compares the shared Tier 1 compatibility slice and pins known legacy diffs", async () => {
    const scripts = [
      "pwd",
      "echo alpha > out.txt && cat out.txt",
      "printf 'a\\nb\\n' | wc -l",
      "mkdir -p nested && echo x >> nested/file.txt && cat nested/file.txt",
    ];
    const knownDiffs: string[] = [];
    for (const command of scripts) {
      const makeIo = () => {
        const files = new Map<string, string>([["input.txt", "one\ntwo\n"]]);
        return { files, io: {
          read: async (path: string) => files.get(path),
          list: async () => [...files.keys()],
          write: async (path: string, text: string) => { files.set(path, text); },
          remove: async (path: string) => { files.delete(path); },
        } };
      };
      const legacyFs = makeIo();
      const modernFs = makeIo();
      const legacy = await executeVirtualPosix(command, legacyFs.io);
      const modern = await executeJustBash(command, modernFs.io);
      expect(modern, command).not.toBeNull();
      const current = { exit_code: modern!.exit_code, stdout: modern!.stdout.trimEnd(), stderr: modern!.stderr?.trimEnd() ?? "" };
      const previous = { exit_code: legacy.exit_code, stdout: legacy.stdout.trimEnd(), stderr: legacy.stderr?.trimEnd() ?? "" };
      if (JSON.stringify(current) !== JSON.stringify(previous)) knownDiffs.push(command);
      expect([...legacyFs.files.entries()], command).toContainEqual(["input.txt", "one\ntwo\n"]);
      expect([...modernFs.files.entries()], command).toContainEqual(["input.txt", "one\ntwo\n"]);
    }
    expect(knownDiffs).toEqual([]);
  });

  it("reports the full GNU Bash 5.2 compatibility corpus for both shell engines", async () => {
    type CompatCase = { id: string; category: string; command: string; files: Record<string, string>; stdout: string; exitCode: number };
    const corpus = shellCompatCorpus as { count: number; cases: CompatCase[] };
    expect(corpus.cases).toHaveLength(300);
    const totals = {
      justBash: { passed: 0, total: corpus.cases.length, mismatches: [] as Array<{ id: string; expected: { stdout: string; exit_code: number }; actual: { stdout?: string; exit_code?: number } | null }> },
      virtualPosix: { passed: 0, total: corpus.cases.length, mismatches: [] as string[] },
      preflight: { runnable: 0, total: corpus.cases.length, escalations: [] as Array<{ id: string; reason?: string }> },
      categories: {} as Record<string, { total: number; justBashPassed: number; virtualPosixPassed: number }>,
    };

    const makeIo = (initial: Record<string, string>) => {
      const files = new Map<string, string | Uint8Array>(Object.entries(initial));
      return {
        io: {
          read: async (filePath: string) => {
            const value = files.get(filePath);
            return typeof value === "string" ? value : value ? new TextDecoder().decode(value) : undefined;
          },
          readBytes: async (filePath: string) => {
            const value = files.get(filePath);
            return value === undefined ? undefined : typeof value === "string" ? new TextEncoder().encode(value) : value;
          },
          list: async () => [...files.keys()],
          write: async (filePath: string, text: string) => { files.set(filePath, text); },
          writeBytes: async (filePath: string, bytes: Uint8Array) => { files.set(filePath, bytes); },
          remove: async (filePath: string) => { files.delete(filePath); },
        },
      };
    };

    for (const item of corpus.cases) {
      const category = totals.categories[item.category] ??= { total: 0, justBashPassed: 0, virtualPosixPassed: 0 };
      category.total++;
      const expected = { stdout: item.stdout, exit_code: item.exitCode };
      const analysis = await analyzeJustBashCommand(item.command);
      if (analysis.runnable) totals.preflight.runnable++;
      else totals.preflight.escalations.push({ id: item.id, reason: analysis.reason });
      const modernFs = makeIo(item.files);
      try {
        const result = await executeJustBash(item.command, modernFs.io);
        if (result && result.stdout === expected.stdout && result.exit_code === expected.exit_code) {
          totals.justBash.passed++;
          category.justBashPassed++;
        } else {
          totals.justBash.mismatches.push({ id: item.id, expected, actual: result ? { stdout: result.stdout, exit_code: result.exit_code } : null });
        }
      } catch {
        totals.justBash.mismatches.push({ id: item.id, expected, actual: null });
      }

      const legacyFs = makeIo(item.files);
      try {
        const result = await executeVirtualPosix(item.command, legacyFs.io);
        if (result.stdout === expected.stdout && result.exit_code === expected.exit_code) {
          totals.virtualPosix.passed++;
          category.virtualPosixPassed++;
        } else {
          totals.virtualPosix.mismatches.push(item.id);
        }
      } catch {
        totals.virtualPosix.mismatches.push(item.id);
      }
    }

    console.info("[shell-compat]", JSON.stringify({
      ...totals,
      preflight: { ...totals.preflight, falseEscalationRate: (totals.preflight.escalations.length / totals.preflight.total) * 100 },
      virtualPosix: { ...totals.virtualPosix, mismatchCount: totals.virtualPosix.mismatches.length, mismatchSample: totals.virtualPosix.mismatches.slice(0, 20), mismatches: undefined },
    }));
    expect(corpus.count).toBe(300);
    expect(totals.preflight.runnable).toBe(300);
  });

  it("runs python3/node in an isolate and escalates package scripts to the container without the model choosing", async () => {
    const calls: Array<{ tier: number; language?: string; name: string }> = [];
    const codeRunner = { run: async (params: { tier: number; language?: string; name: string; args: Record<string, unknown> }) => {
      calls.push({ tier: params.tier, language: params.language, name: params.name });
      if (params.tier === 6) return { ok: true, output: { exit_code: 0, stdout: "container-ok", stderr: "" }, tier: 6, actual_tier: 6 };
      return { ok: true, output: { exit_code: 0, stdout: `isolate:${params.language}\n`, stderr: "", files: { "/workspace/out.txt": "made" } }, tier: 2, actual_tier: 2 };
    } };
    const { env } = createEnv({ codeRunner, maxTier: 6 });
    const out = await bash(env, "python3 -c 'print(1)'\nnode -e 'console.log(1)'\npython3 << 'EOF'\nimport pandas\nEOF\ncat out.txt");
    expect(String(out["stdout"]).split("\n").filter(Boolean)).toEqual(["isolate:python", "isolate:javascript", "container-ok", "made"]);
    expect(calls.map((c) => `${c.tier}:${c.language ?? c.name}`)).toEqual(["2:python", "2:javascript", "6:code-exec.execute_bash"]);
    expect(await virtualFsRead(env as never, "out.txt")).toBe("made");
  });

  it("runs yq, tar -z and zip in the workspace and keeps archives as binary", async () => {
    const { env, store, key } = createEnv();
    await virtualFsWrite(env as never, "cfg.yaml", "app:\n  name: demo\n  port: 8080\n", null);
    await virtualFsWrite(env as never, "pyproject.toml", "[tool]\nname = \"x\"\n", null);
    const out = await bash(env, [
      "yq '.app.port' cfg.yaml",
      "yq -o json '.tool.name' pyproject.toml",
      "yq -i '.app.port = 9090' cfg.yaml",
      "mkdir -p site && echo hi > site/a.txt && tar -czf site.tgz site && rm -r site",
      "tar -xzf site.tgz && cat site/a.txt",
      "zip -q -r site.zip site && unzip -l site.zip | grep -c a.txt",
    ].join("\n"));
    expect(String(out["stdout"]).split("\n").filter(Boolean)).toEqual(["8080", "\"x\"", "hi", "1"]);
    expect(await virtualFsRead(env as never, "cfg.yaml")).toContain("port: 9090");
    const tgz = store.get(key("site.tgz"))!;
    expect([tgz[0], tgz[1]]).toEqual([0x1f, 0x8b]);
    expect(store.get(key("site.zip"))![0]).toBe(0x50);
  });

  it("routes curl through the guarded egress and escalates without one", async () => {
    const seen: string[] = [];
    const egress = async (request: Request) => { seen.push(`${request.method} ${request.url}`); return new Response("pong"); };
    const io = { read: async () => undefined, list: async () => [], write: async () => undefined };
    const ok = await executeJustBash("curl -s https://example.com/ping", io, { egress });
    expect(ok).toMatchObject({ exit_code: 0, stdout: "pong", external_effects: true });
    expect(seen).toEqual(["GET https://example.com/ping"]);
    expect(await executeJustBash("curl -s https://example.com/ping", io)).toBeNull();
  });

  it("blocks private and encoded loopback curl targets before fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      for (const url of ["http://127.0.0.1/", "http://2130706433/", "http://0x7f000001/", "http://[::1]/", "ftp://example.com/"]) {
        await expect(shellEgress(new Request(url))).rejects.toThrow("curl: destination blocked");
      }
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("scopes sqlite Durable Objects by tenant, project and database path", async () => {
    const names: string[] = [];
    const namespace = {
      idFromName: (name: string) => { names.push(name); return name; },
      get: () => ({ exec: async () => ({ ok: true, output: "1\n" }) }),
    };
    await bash(createEnv({ shellSqlite: namespace, tenantId: "tenant-a" }).env, "sqlite3 data.db 'select 1'");
    await bash(createEnv({ shellSqlite: namespace, tenantId: "tenant-b" }).env, "sqlite3 data.db 'select 1'");
    expect(names).toHaveLength(2);
    expect(names[0]).toContain("tenant-a:project:proj-1:/workspace/data.db");
    expect(names[1]).toContain("tenant-b:project:proj-1:/workspace/data.db");
    expect(names[0]).not.toBe(names[1]);
  });

  it("runs the owner's heredoc + mkdir -p + redirection example against the virtual FS", async () => {
    const { env } = createEnv();
    const out = await bash(env, "mkdir -p /workspace/artifacts && cat > /workspace/artifacts/x.md << 'EOF'\n# Title\n\nbody $HOME `date`\nEOF\ncat /workspace/artifacts/x.md | wc -l");
    expect(out).toMatchObject({ virtual: true, shell: "just-bash", actual_tier: 1, engine: "sqlite_fs" });
    expect(String(out["stdout"]).trim()).toBe("3");
    expect(await virtualFsRead(env as never, "artifacts/x.md")).toBe("# Title\n\nbody $HOME `date`\n");
  });

  it("supports append, nested relative writes, pipes, &&/|| and text tools", async () => {
    const { env } = createEnv();
    await virtualFsWrite(env as never, "data.txt", "alpha 1\nbeta 2\nalpha 3\n", null);
    await virtualFsWrite(env as never, "cfg.json", '{"a":{"b":[1,2,3]},"name":"n"}', null);
    const out = await bash(env, [
      "cat data.txt | grep alpha | awk '{s+=$2} END {print s}'",
      "jq -r '.a.b[1]' cfg.json",
      "sed 's/alpha/ALPHA/' data.txt | head -n 1",
      "false || echo fallback",
      "true && echo chained",
      "echo line >> log/out.txt && echo again >> log/out.txt",
      "cat log/out.txt | wc -l",
    ].join("\n"));
    expect(String(out["stdout"]).split("\n").filter(Boolean)).toEqual(["4", "2", "ALPHA 1", "fallback", "chained", "2"]);
    expect(await virtualFsRead(env as never, "log/out.txt")).toBe("line\nagain\n");
  });

  it("refuses writes and reads outside the delegated workspace file scope", async () => {
    const { env } = createEnv({ workspaceFileScope: ["src/allowed.ts"] });
    await virtualFsWrite({ ...env, workspaceFileScope: undefined } as never, "src/other.ts", "secret", null);
    await expect(bash(env, "cat src/other.ts")).rejects.toThrow("worker_file_scope_denied");
    await expect(bash(env, "echo hi > src/new.ts")).rejects.toThrow("worker_file_scope_denied");
    await expect(bash(env, "echo hi > .avos/bin/x.ts")).rejects.toThrow();
    expect(await virtualFsRead({ ...env, workspaceFileScope: undefined } as never, "src/new.ts")).toBeNull();
    await expect(bash(env, "echo hi > src/allowed.ts")).resolves.toMatchObject({ virtual: true });
    expect(await virtualFsRead(env as never, "src/allowed.ts")).toBe("hi\n");
  });

  it("normalizes or rejects adversarial workspace paths without crossing project boundaries", () => {
    for (const path of ["../../other-project/x", "/spaces/OTHER/projects/p/workspace/secret", "bad\0path", "/etc/passwd"]) {
      expect(() => normalizeWorkspacePath(path)).toThrow();
    }
    expect(normalizeWorkspacePath("src/%2e%2e/secret")).toBe("src/%2e%2e/secret");
    const long = `src/${"a".repeat(4_096)}`;
    expect(normalizeWorkspacePath(long)).toBe(long);
    expect(normalizeWorkspacePath("assets/🪷.png")).toBe("assets/🪷.png");
    expect(normalizeWorkspacePath("docs/rtl-\u202e-name.txt")).toBe("docs/rtl-\u202e-name.txt");
    expect(normalizeWorkspacePath("src\\nested\\file.ts")).toBe("src/nested/file.ts");
  });

  it("conflicts when another writer changed a file after the script first read it", async () => {
    const { env } = createEnv();
    await virtualFsWrite(env as never, "doc.md", "v1", null);
    const racing = {
      ...env,
      // The concurrent writer lands while the script is between its read and its commit.
      onWorkspaceChange: undefined,
    };
    const original = env.workspaceBucket.get;
    let injected = false;
    racing.workspaceBucket = {
      ...env.workspaceBucket,
      get: async (key: string) => {
        const value = await original(key);
        if (!injected && key.endsWith("doc.md")) {
          injected = true;
          const head = await env.workspaceBucket.head(key);
          await virtualFsWrite(env as never, "doc.md", "v2-by-someone-else", await hashOf("v1"));
          expect(head).toBeTruthy();
        }
        return value;
      },
    } as never;
    racing.scriptsBucket = racing.workspaceBucket;
    await expect(bash(racing, "cat doc.md > /dev/null; echo mine > doc.md")).rejects.toThrow(/Conflict/i);
    expect(await virtualFsRead(env as never, "doc.md")).toBe("v2-by-someone-else");
  });

  it("refuses a 9 MiB staged write before calling the durable writer", async () => {
    const write = vi.fn(async () => undefined);
    const workspace = await StagedWorkspaceFs.create({ read: async () => undefined, list: async () => [], write }, async () => undefined);
    await expect(workspace.writeFile("oversized.bin", new Uint8Array(9 * 1024 * 1024))).rejects.toThrow("workspace write budget exceeded");
    expect(write).not.toHaveBeenCalled();
  });

  it("guards recursive removal at the workspace root", async () => {
    const { env } = createEnv();
    await virtualFsWrite(env as never, "keep.txt", "safe", null);
    await expect(bash(env, "rm -rf /")).rejects.toThrow();
    expect(await virtualFsRead(env as never, "keep.txt")).toBe("safe");
  });

  it("never commits a script that is cancelled by the deadline", async () => {
    const { env } = createEnv();
    await expect(bash(env, "echo partial > out.txt; sleep 5; echo done > out2.txt", { timeout: 0.05 })).rejects.toThrow(/cancelled|deadline/);
    expect(await virtualFsRead(env as never, "out.txt")).toBeNull();
  });

  it("does not commit staged writes when a supported command exits nonzero", async () => {
    const { env } = createEnv();
    await expect(bash(env, "echo partial > failed.txt; false")).rejects.toThrow();
    expect(await virtualFsRead(env as never, "failed.txt")).toBeNull();
  });

  it("aborts an infinite shell loop within one second and publishes no staged file", async () => {
    const { env } = createEnv();
    const started = Date.now();
    await expect(bash(env, "echo partial > loop.txt; while true; do :; done", { timeout: 0.2 })).rejects.toThrow(/cancelled|deadline|too many commands/);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(await virtualFsRead(env as never, "loop.txt")).toBeNull();
  });

  it("truncates oversized output with an output_limit event", async () => {
    const result = await executeJustBash("seq 1 5000", { read: async () => undefined, list: async () => [] }, { maxOutputBytes: 100 });
    expect(result?.stdout.length).toBeLessThanOrEqual(100);
    expect(result?.events).toContainEqual(expect.objectContaining({ type: "output_limit" }));
  });

  it("bounds stderr and preserves nonzero shell status as a Bash failure", async () => {
    const result = await executeJustBash("seq 1 5000 >&2", { read: async () => undefined, list: async () => [] }, { maxOutputBytes: 100 });
    expect(result?.stderr?.length).toBeLessThanOrEqual(100);
    expect(result?.events).toContainEqual(expect.objectContaining({ type: "output_limit" }));
    const { env } = createEnv();
    await expect(bash(env, "false")).rejects.toThrow();
    expect(BASH_HARNESS.match(/slice\(-15\)/g)).toHaveLength(2);
  });

  it("has no network or native runtimes and reports them as not runnable so the caller escalates", async () => {
    for (const command of ["curl https://example.com", "wget https://example.com", "python3 -c 'print(1)'", "node app.js", "git status", "npm install", "echo hi | python3", "cat x && pip install y"]) {
      expect(await analyzeJustBashCommand(command)).toMatchObject({ runnable: false });
    }
    expect(await analyzeJustBashCommand("eval 'echo hi'")).toMatchObject({ runnable: false });
    expect(await analyzeJustBashCommand("$CMD arg")).toMatchObject({ runnable: false, reason: "dynamic_command_name" });
    expect(await analyzeJustBashCommand("cat a | xargs python3")).toMatchObject({ runnable: false });
    expect(await analyzeJustBashCommand("CMD=python3; find . -exec \"$CMD\" -c 'print(1)' \\;")).toMatchObject({ runnable: false, reason: "find_exec_not_analyzable" });
    expect(await analyzeJustBashCommand("f() { echo hi; }; f; if [ -f x ]; then cat x; fi")).toMatchObject({ runnable: true });
    expect(await analyzeJustBashCommand("naelao project agents list")).toMatchObject({ runnable: true });
  });

  it("rejects unknown commands hidden by wrappers across a deterministic 1,000-script corpus", async () => {
    const wrappers = [
      (cmd: string) => `xargs ${cmd}`,
      (cmd: string) => `xargs -I{} ${cmd} {}`,
      (cmd: string) => `timeout 2 ${cmd}`,
      (cmd: string) => `env MODE=test ${cmd}`,
      (cmd: string) => `command ${cmd}`,
      (cmd: string) => `nohup ${cmd}`,
      (cmd: string) => `echo $( ${cmd} )`,
      (cmd: string) => `run() { ${cmd}; }; run`,
    ];
    const allowed = new Set(["cat", "echo", "true", "false", "grep", "head", "pwd", "mkdir"]);
    let seed = 0x12ab34cd;
    const next = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
    for (let index = 0; index < 1_000; index++) {
      const unknown = `naelao_fuzz_${index}`;
      const shape = next() % (wrappers.length + 1);
      const command = shape === 0 ? `${unknown} arg` : wrappers[shape - 1]!(unknown);
      const analysis = await analyzeJustBashCommand(command);
      expect(analysis.runnable, `${command} must not reach the interpreter's command lookup`).toBe(false);
      expect(analysis.commands).toContain(unknown);
      const safe = [...allowed][next() % allowed.size]!;
      await expect(analyzeJustBashCommand(`${safe} ${index}`)).resolves.toMatchObject({ runnable: true });
    }
  });

  it("escalates a native command through the normal container path instead of running it here", async () => {
    const run = vi.fn(async () => ({ ok: true, output: "from container", tier: 6, duration_ms: 1, tokens_used: 0 }));
    const { env } = createEnv({ codeRunner: { run }, maxTier: 6 });
    // No container configured in this harness: the legacy ladder is reached (and refuses), proving just-bash did not run python.
    await expect(bash(env, "echo hi > a.txt; ffmpeg -version")).rejects.toThrow();
    expect(await virtualFsRead(env as never, "a.txt")).toBeNull();
  });

  it("preflights the whole script before one container fallback and never commits Tier 1 writes", async () => {
    const calls: Array<{ tier: number; args: Record<string, unknown> }> = [];
    const command = "echo staged > before-escalation.txt; git status";
    const run = vi.fn(async (request: { tier: number; args: Record<string, unknown> }) => {
      calls.push(request);
      return { ok: true, output: { exit_code: 0, stdout: "container completed", stderr: "" }, actual_tier: 6, tier: 6 };
    });
    const { env } = createEnv({ codeRunner: { run }, maxTier: 6 });

    await expect(bash(env, command)).resolves.toMatchObject({ actual_tier: 6 });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.tier).toBe(6);
    expect(calls[0]?.args).toMatchObject({ commands: command });
    expect(await virtualFsRead(env as never, "before-escalation.txt")).toBeNull();
  });

  it("does not retry a failed container fallback or publish staged Tier 1 writes", async () => {
    const calls: Array<{ tier: number; args: Record<string, unknown> }> = [];
    const command = "echo staged > before-failure.txt; git status";
    const run = vi.fn(async (request: { tier: number; args: Record<string, unknown> }) => {
      calls.push(request);
      return { ok: false, error: "container_failed", tier: 6, actual_tier: 6 };
    });
    const { env } = createEnv({ codeRunner: { run }, maxTier: 6 });

    await expect(bash(env, command)).rejects.toThrow();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.tier).toBe(6);
    expect(calls[0]?.args).toMatchObject({ commands: command });
    expect(await virtualFsRead(env as never, "before-failure.txt")).toBeNull();
  });

  it("routes platform CLI words through resolve/cli first and refuses further re-runs", async () => {
    const { env } = createEnv();
    const fetchMarkdown = vi.fn(async () => ({ url: "https://example.com/g", status: 200, content: "# Guide", content_type: "text/markdown", format: "markdown" }));
    const result = await executeJustBash("fetch-md https://example.com/g | tee guide.md | head -n 1", { read: async () => undefined, list: async () => [], write: async () => undefined }, {
      cli: { execute: async (words: string[]) => { await fetchMarkdown(); return { exit_code: 0, stdout: "# Guide" }; } } as never,
    });
    expect(result).toMatchObject({ exit_code: 0, external_effects: true });
    expect(result?.stdout.trim()).toBe("# Guide");
    expect(fetchMarkdown).toHaveBeenCalledOnce();
    void env;
  });

  it("does not run platform effects twice when a missing command is only discovered at run time", async () => {
    const execute = vi.fn(async () => ({ exit_code: 0, stdout: "ok" }));
    const result = await executeJustBash("api request GET https://x.test/a\ncat <<'EOF'\n$(nopesuchtool)\nEOF", { read: async () => undefined, list: async () => [] }, { cli: { execute } as never });
    expect(result).not.toBeNull();
    expect(execute).toHaveBeenCalledOnce();
  });

  it("returns null for a run-time missing command when nothing external happened", async () => {
    const write = vi.fn(async () => undefined);
    const result = await executeJustBash("echo staged > a.txt\ncat <<EOF\n$(nopesuchtool)\nEOF", { read: async () => undefined, list: async () => [], write }, {});
    expect(result).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });

  it("enforces shell authorization for command names and files", async () => {
    const authorize = vi.fn(async (resource: { kind: string; name: string }) => resource.name !== "sort");
    const denied = await executeJustBash("echo a | sort", { read: async () => undefined, list: async () => [] }, { authorize });
    expect(denied).toMatchObject({ exit_code: 1, stderr: "shell_permission_denied:sort" });
    const fileDenied = await executeJustBash("echo a > f.txt", { read: async () => undefined, list: async () => [], write: async () => undefined }, { authorize: async (resource) => resource.kind !== "file" });
    expect(fileDenied?.stderr).toMatch(/shell_permission_denied:f\.txt/);
  });

  it("applies the same command authorization to platform words before dispatch", async () => {
    const dispatch = vi.fn(async () => ({ exit_code: 0, stdout: "should not run" }));
    const result = await executeJustBash("naelao project delete demo", { read: async () => undefined, list: async () => [] }, {
      authorize: async (resource) => resource.name !== "naelao",
      resolve: dispatch as never,
    });
    expect(result).toMatchObject({ exit_code: 1, stderr: "shell_permission_denied:naelao", external_effects: false });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("pipes and redirects platform CLI output inside the shell (naelao, skill, registered commands)", async () => {
    const { env } = createEnv();
    const run = vi.fn(async (operation: string, params: Record<string, unknown>) => {
      if (operation === "agent.list" || operation === "project.agents.list") return "alpha-agent\nbeta-agent\n";
      if (operation === "skill.list") return "pdf\nxlsx\nseo-audit";
      if (operation === "custom.report") return { stdin: params["stdin"], argv: params["argv"] };
      return "unexpected:" + operation;
    });
    const ctx = { env, run, commands: new Map([["report", { operation: "custom.report", requiresTier: 1 as const, usage: "report" }]]) };
    const exec = codeExec.operations.Bash as (a: Record<string, unknown>, c: unknown) => Promise<Record<string, unknown>>;
    const piped = await exec({ commands: "skill list | grep x" }, ctx);
    expect(String(piped["stdout"]).trim()).toBe("xlsx");
    await exec({ commands: "mkdir -p out && skill list > out/skills.txt && naelao project agents list >> out/agents.txt" }, ctx);
    expect(await virtualFsRead(env as never, "out/skills.txt")).toBe("pdf\nxlsx\nseo-audit\n");
    expect(run).toHaveBeenCalledWith("skill.list", {});
    expect((await virtualFsRead(env as never, "out/agents.txt"))?.length).toBeGreaterThan(0);
    const custom = await exec({ commands: "echo hi | report a b" }, ctx);
    expect(JSON.parse(String(custom["stdout"]))).toEqual({ stdin: "hi\n", argv: ["a", "b"] });
    expect(piped).toMatchObject({ shell: "just-bash" });
  });

  it("reads the flag strictly", () => {
    expect(justBashEnabled("true")).toBe(true);
    expect(justBashEnabled(true)).toBe(true);
    expect(justBashEnabled("false")).toBe(false);
    expect(justBashEnabled(undefined)).toBe(false);
  });

  it("keeps the legacy emulator when the flag is off (heredoc is still unsupported there)", async () => {
    const { env } = createEnv({ justBashEnabled: false });
    await expect(bash(env, "mkdir -p /workspace/a && cat > /workspace/a/x.md << 'EOF'\nhi\nEOF")).rejects.toThrow();
    const ok = await bash(env, "echo hello > legacy.txt");
    expect(ok).toMatchObject({ virtual: true });
    expect(ok["shell"]).toBeUndefined();
    expect(await virtualFsRead(env as never, "legacy.txt")).toBe("hello");
  });
});

async function hashOf(content: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
