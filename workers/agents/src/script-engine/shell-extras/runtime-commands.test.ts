import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Bash, defineCommand, InMemoryFs } from "just-bash/browser";
import { describe, expect, it, vi } from "vitest";
import { compileDynamicCode } from "../dynamic-code.js";
import { TierMemory } from "./python-router.js";
import { buildJsShellHarness, buildPythonShellHarness, createRuntimeCommands, type RuntimeHooks, type RuntimeRunResult } from "./runtime-commands.js";

const ok = (stdout = "", extra: Partial<RuntimeRunResult> = {}): RuntimeRunResult => ({ exit_code: 0, stdout, stderr: "", ...extra });

function setup(opts: { isolate?: RuntimeHooks["isolate"]; container?: RuntimeHooks["container"] | null; files?: Record<string, string> } = {}) {
  const isolate = vi.fn(opts.isolate ?? (async () => ok("iso\n")));
  const container = opts.container === null ? undefined : vi.fn(opts.container ?? (async () => ok("box\n")));
  const onStep = vi.fn();
  const fs = new InMemoryFs(opts.files ?? {});
  const hooks: RuntimeHooks = { isolate, ...(container ? { container } : {}), onStep };
  const bash = new Bash({ fs, cwd: "/", customCommands: createRuntimeCommands(defineCommand, hooks, new TierMemory()) });
  return { bash, fs, isolate, container, onStep };
}

describe("python3 routing", () => {
  it("runs stdlib scripts in the isolate", async () => {
    const t = setup();
    const r = await t.bash.exec(`python3 -c 'import json; print(json.dumps(1))'`);
    expect(r).toMatchObject({ stdout: "iso\n", exitCode: 0 });
    expect(t.isolate.mock.calls[0]![0]).toMatchObject({ language: "python", code: "import json; print(json.dumps(1))", argv: ["-c"] });
    expect(t.container).not.toHaveBeenCalled();
    expect(t.onStep).toHaveBeenCalledWith(expect.objectContaining({ runtime: "python", tier: "isolate", exit_code: 0, escalated: false }));
  });

  it("sends a script's local modules (and its folder when it lists it) to the isolate", async () => {
    const t = setup();
    await t.fs.mkdir("/w/pkg", { recursive: true });
    await t.fs.writeFile("/w/roman.py", "import pkg.util\n");
    await t.fs.writeFile("/w/pkg/__init__.py", "");
    await t.fs.writeFile("/w/pkg/util.py", "X = 1\n");
    await t.fs.writeFile("/w/data.csv", "a,b\n");
    await t.fs.writeFile("/w/test_roman.py", "import os, roman\nprint(os.listdir('.'))\n");
    await t.bash.exec("cd /w && python3 test_roman.py");
    expect(Object.keys(t.isolate.mock.calls[0]![0].files).sort()).toEqual(["/w/data.csv", "/w/pkg/__init__.py", "/w/pkg/util.py", "/w/roman.py"]);
  });

  it("sends non-stdlib imports straight to the container", async () => {
    const t = setup();
    const r = await t.bash.exec(`python3 -c 'import pandas'`);
    expect(r.stdout).toBe("box\n");
    expect(t.isolate).not.toHaveBeenCalled();
    const req = t.container!.mock.calls[0]![0];
    expect(req.command).toMatch(/^cd '\/' && python3 '\/workspace\/\.naelao\/tmp\/[0-9a-f]{16}\.py'; rc=\$\?; rm -f /);
    expect(Object.entries(req.files).find(([k]) => k.endsWith(".py"))?.[1]).toBe("import pandas");
  });

  it("escalates an isolate ModuleNotFoundError and remembers it", async () => {
    const t = setup({ isolate: async () => ({ exit_code: 1, stdout: "", stderr: "ModuleNotFoundError: No module named '_sqlite3'\n" }) });
    const first = await t.bash.exec(`python3 -c 'import sqlite3'`);
    expect(first).toMatchObject({ stdout: "box\n", exitCode: 0 });
    expect(t.isolate).toHaveBeenCalledTimes(1);
    expect(t.onStep.mock.calls.map((c) => [c[0].tier, c[0].escalated])).toEqual([["isolate", false], ["container", true]]);
    await t.bash.exec(`python3 -c 'import sqlite3'`);
    expect(t.isolate).toHaveBeenCalledTimes(1);
    expect(t.container).toHaveBeenCalledTimes(2);
  });

  it("does not escalate ordinary user errors", async () => {
    for (const stderr of ["SyntaxError: invalid syntax\n", "ZeroDivisionError: division by zero\n", "NameError: name 'q' is not defined\n"]) {
      const t = setup({ isolate: async () => ({ exit_code: 1, stdout: "", stderr }) });
      const r = await t.bash.exec(`python3 -c 'print(1/0)'`);
      expect(r).toMatchObject({ exitCode: 1, stderr });
      expect(t.container).not.toHaveBeenCalled();
    }
  });

  it("runs in the isolate even without a container hook", async () => {
    const t = setup({ container: null });
    expect((await t.bash.exec(`python3 -c 'import numpy'`)).stdout).toBe("iso\n");
  });

  it("teaches the exact recovery when an isolate-only Python command needs an unavailable container", async () => {
    const t = setup({
      container: null,
      isolate: async () => ({ exit_code: 1, stdout: "", stderr: "ModuleNotFoundError: No module named 'pandas'\n" }),
    });
    const result = await t.bash.exec(`python3 -c 'import pandas'`);
    expect(result).toMatchObject({
      exitCode: 1,
      stderr: "ModuleNotFoundError: No module named 'pandas'\nThis Python command needs the project container; enable Tier 6 for this Project, then retry the same command.\n",
    });
  });

  it("passes heredoc and pipe stdin as code", async () => {
    const t = setup();
    await t.bash.exec(`python3 << 'EOF'\nprint("hi")\nEOF`);
    expect(t.isolate.mock.calls[0]![0]).toMatchObject({ code: 'print("hi")\n', argv: ["-"] });
    await t.bash.exec(`echo 'print(2)' | python3 - a b`);
    expect(t.isolate.mock.calls[1]![0]).toMatchObject({ code: "print(2)\n", argv: ["-", "a", "b"] });
  });

  it("runs script files with arguments and ignores -u", async () => {
    const t = setup({ files: { "/job.py": "import sys\nprint(sys.argv)" } });
    await t.bash.exec(`python3 -u job.py x y`);
    expect(t.isolate.mock.calls[0]![0]).toMatchObject({ code: "import sys\nprint(sys.argv)", argv: ["job.py", "x", "y"], cwd: "/" });
    expect((await t.bash.exec(`python3 nope.py`)).exitCode).toBe(2);
  });

  it("gathers workspace files named by string literal and writes returned files back", async () => {
    const t = setup({
      files: { "/data.txt": "hello", "/other.txt": "unused" },
      isolate: async () => ok("done\n", { files: { "/out/result.txt": "R", "/data.txt": null } }),
    });
    const r = await t.bash.exec(`python3 -c "print(open('data.txt').read())"`);
    expect(r.stdout).toBe("done\n");
    expect(t.isolate.mock.calls[0]![0].files).toEqual({ "/data.txt": "hello" });
    expect(await t.fs.readFile("/out/result.txt")).toBe("R");
    expect(await t.fs.exists("/data.txt")).toBe(false);
    expect(await t.fs.exists("/other.txt")).toBe(true);
  });

  it("handles --version, -m json.tool and a missing -c argument", async () => {
    const t = setup();
    expect((await t.bash.exec("python3 --version")).stdout).toBe("Python 3.12.x (naelao isolate)\n");
    expect(t.isolate).not.toHaveBeenCalled();
    await t.bash.exec(`echo '{"a":1}' | python3 -m json.tool`);
    expect(t.isolate.mock.calls[0]![0]).toMatchObject({ argv: ["json.tool"], stdin: '{"a":1}\n' });
    expect(t.isolate.mock.calls[0]![0].code).toContain("runpy.run_module");
    expect((await t.bash.exec("python3 -c")).exitCode).toBe(2);
  });

  it("routes -m with a non-stdlib module to the container with a module command", async () => {
    const t = setup();
    await t.bash.exec("python -m pytest -q tests");
    expect(t.container!.mock.calls[0]![0].command).toContain("python -m 'pytest' '-q' 'tests'");
  });

  it("turns isolate hook failures into escalation", async () => {
    const t = setup({ isolate: async () => { throw new Error("worker_loader_unavailable"); } });
    expect((await t.bash.exec(`python3 -c 'print(1)'`)).stdout).toBe("box\n");
  });
});

describe("pip", () => {
  it("routes pip install to the container with the original command", async () => {
    const t = setup();
    const r = await t.bash.exec("pip install requests==2.0");
    expect(r.stdout).toBe("box\n");
    expect(t.container!.mock.calls[0]![0].command).toBe("cd '/' && 'pip' 'install' 'requests==2.0'");
    expect(t.onStep).toHaveBeenCalledWith(expect.objectContaining({ tier: "container", escalated: false }));
  });
  it("explains itself without a container", async () => {
    const t = setup({ container: null });
    const r = await t.bash.exec("pip3 install x");
    expect(r).toMatchObject({ exitCode: 1, stderr: "pip install needs the project container; pure stdlib python runs in the isolate\n" });
  });
});

describe("node / js-exec", () => {
  it("runs -e and -p in the isolate", async () => {
    const t = setup();
    await t.bash.exec(`node -e 'console.log(1)' a`);
    expect(t.isolate.mock.calls[0]![0]).toMatchObject({ language: "javascript", code: "console.log(1)", argv: ["a"] });
    await t.bash.exec(`js-exec -p '1+1'`);
    expect(t.isolate.mock.calls[1]![0].code).toContain("console.log(\n1+1\n)");
    expect((await t.bash.exec("node --version")).stdout).toBe("v22.0.0 (naelao isolate)\n");
    expect(t.isolate).toHaveBeenCalledTimes(2);
  });
  it("runs files and stdin", async () => {
    const t = setup({ files: { "/app.js": "console.log(process.argv)" } });
    await t.bash.exec("node app.js q");
    expect(t.isolate.mock.calls[0]![0]).toMatchObject({ code: "console.log(process.argv)", argv: ["/app.js", "q"] });
    await t.bash.exec(`echo 'console.log(3)' | node`);
    expect(t.isolate.mock.calls[1]![0].code).toBe("console.log(3)\n");
  });
  it("gathers a script's relative CommonJS dependencies into the isolate request", async () => {
    const t = setup({ files: {
      "/job/test.js": "const clamp = require('./clamp.js'); console.log(clamp(12, 0, 10));",
      "/job/clamp.js": "module.exports = (value, min, max) => Math.max(min, Math.min(max, value));",
    } });
    await t.bash.exec("cd /job && node test.js");
    expect(t.isolate).toHaveBeenCalledTimes(1);
    expect(t.isolate.mock.calls[0]![0].files).toEqual({
      "/job/clamp.js": "module.exports = (value, min, max) => Math.max(min, Math.min(max, value));",
    });
    expect(t.isolate.mock.calls[0]![0].modules).toEqual(t.isolate.mock.calls[0]![0].files);
    expect(t.container).not.toHaveBeenCalled();
  });
  it("sends ES modules, npm packages and fetch to the container", async () => {
    const t = setup();
    for (const code of ["import x from 'y'", "const _ = require('lodash')", "fetch('https://a.b')"]) await t.bash.exec(`node -e "${code}"`);
    expect(t.isolate).not.toHaveBeenCalled();
    expect(t.container).toHaveBeenCalledTimes(3);
  });
  it("escalates isolate guest-compile rejections", async () => {
    const t = setup({ isolate: async () => ({ exit_code: 1, stdout: "", stderr: "code_dynamic_import_forbidden" }) });
    expect((await t.bash.exec(`node -e 'x()'`)).stdout).toBe("box\n");
    expect(t.container!.mock.calls[0]![0].command).toMatch(/^cd '\/' && node '\/workspace\/\.naelao\/tmp\/[0-9a-f]{16}\.js'/);
  });
  it("uses a direct -p command in the container", async () => {
    const t = setup({ isolate: async () => ({ exit_code: 1, stdout: "", stderr: "isolate_memory" }) });
    await t.bash.exec(`node -p '40+2'`);
    expect(t.container!.mock.calls[0]![0].command).toBe("cd '/' && node -p '40+2'");
  });
});

const hasPython = spawnSync("python3", ["--version"]).status === 0;
describe.skipIf(!hasPython)("python shell harness (local CPython)", () => {
  const dir = mkdtempSync(join(tmpdir(), "naelao-pyh-"));
  writeFileSync(join(dir, "harness.py"), buildPythonShellHarness(10_000));
  const driver = [
    "import sys, json, types",
    "m = types.ModuleType('workers'); m.WorkerEntrypoint = object; m.Response = object; sys.modules['workers'] = m",
    "import harness",
    "print(json.dumps(harness._naelao_run(json.loads(sys.stdin.read()))))",
  ].join("\n");
  const run = (params: Record<string, unknown>) => {
    const r = spawnSync("python3", ["-c", driver], { input: JSON.stringify(params), encoding: "utf8", env: { PYTHONPATH: dir } });
    if (r.status !== 0) throw new Error(r.stderr);
    return JSON.parse(r.stdout) as RuntimeRunResult;
  };

  it("virtualises files, stdin, argv, exit codes and listings", () => {
    const out = run({
      code: [
        "import sys, os, pathlib",
        "print(open('a.txt').read(), sys.argv, sys.stdin.read().strip(), os.path.exists('a.txt'), os.path.exists('zzz'))",
        "with open('out/b.txt', 'w') as f: f.write('B')",
        "pathlib.Path('/w/c.txt').write_text('C')",
        "print(pathlib.Path('/w/c.txt').read_text(), sorted(os.listdir('/w')))",
        "os.remove('a.txt')",
        "sys.exit(3)",
      ].join("\n"),
      argv: ["s.py", "x"], stdin: "in\n", cwd: "/w", files: { "/w/a.txt": "A" },
    });
    expect(out.exit_code).toBe(3);
    expect(out.stdout).toContain("A ['s.py', 'x'] in True False");
    expect(out.stdout).toContain("C ['a.txt', 'c.txt', 'out']");
    expect(out.files).toEqual({ "/w/out/b.txt": "B", "/w/c.txt": "C", "/w/a.txt": null });
  });

  it("reports exceptions on stderr with exit 1", () => {
    const err = run({ code: "open('missing.txt')", argv: ["-c"], cwd: "/w", files: {} });
    expect(err.exit_code).toBe(1);
    expect(err.stderr).toContain("FileNotFoundError");
    expect(run({ code: "import not_a_real_module_xyz", argv: ["-c"], cwd: "/w", files: {} }).stderr).toContain("ModuleNotFoundError");
    expect(run({ code: "print(1/0)", argv: ["-c"], cwd: "/w", files: {} }).stderr).toContain("ZeroDivisionError");
  });

  it("imports sibling modules and packages from the virtual files, and forgets them afterwards", () => {
    const files = { "/w/roman.py": "def to_roman(n):\n    return 'X' * (n // 10)\n", "/w/pkg/__init__.py": "V = 1\n", "/w/pkg/sub.py": "from . import V\nW = V + 1\n" };
    const out = run({ code: "import roman, pkg.sub\nprint(roman.to_roman(30), pkg.sub.W)", argv: ["test_roman.py"], cwd: "/w", files });
    expect(out.stderr).toBe("");
    expect(out.stdout.trim()).toBe("XXX 2");
    expect(run({ code: "import roman", argv: ["-c"], cwd: "/w", files: {} }).stderr).toContain("ModuleNotFoundError");
  });
});

describe("javascript shell harness", () => {
  const dir = mkdtempSync(join(tmpdir(), "naelao-jsh-"));
  let n = 0;
  async function run(code: string, args: Record<string, unknown> = {}): Promise<RuntimeRunResult> {
    const file = join(dir, `h${n++}.mjs`);
    writeFileSync(file, buildJsShellHarness(code, 10_000, (args.modules as Record<string, string> | undefined) ?? {}));
    const mod = await import(/* @vite-ignore */ pathToFileURL(file).href) as { run(a: unknown): Promise<RuntimeRunResult> };
    return mod.run({ stdin: "", argv: [], files: {}, cwd: "/w", ...args });
  }

  it("captures console, fs shim, argv, stdin and exit codes", async () => {
    const out = await run([
      "const fs = require('node:fs'); const path = require('path');",
      "console.log('a', 1, process.argv.slice(1).join(','));",
      "console.error('warn %s', 'x');",
      "fs.writeFileSync('out/r.txt', fs.readFileSync('in.txt', 'utf8') + '!');",
      "console.log(path.join('/a', '../b'), fs.existsSync('in.txt'), fs.readFileSync(0, 'utf8').trim());",
      "fs.unlinkSync('in.txt'); process.exit(4);",
    ].join("\n"), { argv: ["s.js", "q"], stdin: "S\n", files: { "/w/in.txt": "I" } });
    expect(out.exit_code).toBe(4);
    expect(out.stdout).toBe("a 1 s.js,q\n/b true S\n");
    expect(out.stderr).toBe("warn x\n");
    expect(out.files).toEqual({ "/w/out/r.txt": "I!", "/w/in.txt": null });
  });

  it("loads nested relative CommonJS modules and JSON from virtual files", async () => {
    const out = await run([
      "const clamp = require('./lib/clamp.js');",
      "const again = require('./lib/clamp.js');",
      "console.log(clamp(12), clamp === again);",
    ].join("\n"), {
      cwd: "/w",
      argv: ["/w/test.js"],
      files: {
        "/w/lib/clamp.js": "const config = require('../config.json'); module.exports = value => Math.max(config.min, Math.min(config.max, value));",
        "/w/config.json": JSON.stringify({ min: 0, max: 10 }),
      },
      modules: {
        "/w/lib/clamp.js": "const config = require('../config.json'); module.exports = value => Math.max(config.min, Math.min(config.max, value));",
        "/w/config.json": JSON.stringify({ min: 0, max: 10 }),
      },
    });
    expect(out).toMatchObject({ exit_code: 0, stdout: "10 true\n", stderr: "" });
  });

  it("prints -p values and reports uncaught errors and unknown modules", async () => {
    expect((await run("console.log(\n6*7\n)")).stdout).toBe("42\n");
    const thrown = await run("throw new Error('boom')");
    expect(thrown.exit_code).toBe(1);
    expect(thrown.stderr).toContain("Uncaught Error: boom");
    expect((await run("require('lodash')")).stderr).toContain("Cannot find module 'lodash'");
  });

  it("passes the guest compiler (require is rewritten, run is exported)", async () => {
    const compiled = await compileDynamicCode(buildJsShellHarness("const fs = require('fs'); console.log(typeof fs)"), "javascript");
    expect(compiled.javascript).toContain("export async function run");
    await expect(compileDynamicCode(buildJsShellHarness("import x from 'y'"), "javascript")).rejects.toThrow(/code_dependency_not_declared|code_compile_error/);
  });
});
