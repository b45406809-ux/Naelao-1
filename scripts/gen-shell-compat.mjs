#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE_DIR = path.join(ROOT, "tests/fixtures/shell-compat");
const OUTPUT = path.join(FIXTURE_DIR, "cases.json");
const DOCKERFILE = path.join(FIXTURE_DIR, "Dockerfile");
const IMAGE = "naelao-shell-compat:bash-5.2.37";

const cases = [];
const single = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const double = (value) => `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("$", "\\$").replaceAll("`", "\\`")}"`;
const add = (category, command, files = {}) => {
  const id = `${category}-${String(cases.filter((item) => item.category === category).length + 1).padStart(3, "0")}`;
  cases.push({ id, category, command, files });
};

// Quoting and escaping. The metacharacter-looking strings are always quoted data.
const quoteValues = ["plain", "two words", "dollar $HOME", "ticks `date`", "semi; colon", "single ' quote", "double \" quote", "slash \\", "unicode 🪷", "line one\nline two"];
for (const value of quoteValues) add("quoting", `printf '%s\\n' ${single(value)}`);
for (const value of quoteValues.slice(0, 5)) add("quoting", `printf '%s\\n' ${double(value)}`);
for (const value of quoteValues) add("quoting", `printf '%s\\t%s\\n' ${single(value)} ${single("tail")}`);
for (let i = 0; i < 30; i++) add("quoting", `printf '%s:%s\\n' ${single(quoteValues[i % quoteValues.length])} ${single(`tail-${i}`)}`);

// Globbing uses only files created inside a fresh per-case directory.
for (let i = 0; i < 30; i++) {
  const prefix = `g${String(i).padStart(2, "0")}-`;
  const files = { [`${prefix}a.txt`]: "a\n", [`${prefix}b.txt`]: "b\n", [`${prefix}c.md`]: "c\n" };
  const pattern = i % 3 === 0 ? `${prefix}*.txt` : i % 3 === 1 ? `${prefix}?.txt` : `${prefix}[ab].txt`;
  add("globbing", `printf '%s\\n' ${pattern}`, files);
}

// Pipelines, ordering, duplicate removal and counts.
for (let i = 0; i < 30; i++) {
  const a = `item-${i % 7}`;
  const b = `item-${(i + 2) % 7}`;
  add("pipes", `printf '%s\\n' ${single(b)} ${single(a)} ${single(b)} | sort | uniq -c | sed 's/^ *//'`);
}

// Literal heredocs exercise newlines and data that resembles shell syntax.
for (let i = 0; i < 25; i++) {
  const body = [`case-${i}`, `literal $HOME`, "literal $(touch nope)", `unicode-${i}-🪷`].join("\n");
  add("heredocs", `cat <<'NAELAO_EOF'\n${body}\nNAELAO_EOF`);
}

// Arithmetic stays within small signed integers; no division by zero or overflow.
const operators = ["+", "-", "*", "/", "%", "&", "|", "^", "<<", ">>", "**"];
for (let i = 0; i < 35; i++) {
  const left = (i % 9) + 2;
  const right = (i % 4) + 1;
  const operator = operators[i % operators.length];
  add("arithmetic", `printf '%s\\n' "$(( ${left} ${operator} ${right} ))"`);
}

// Indexed arrays and their ordinary quoted expansions.
for (let i = 0; i < 25; i++) {
  const values = [`v${i}`, `word ${i}`, `dollar$${i}`];
  add("arrays", `items=(${values.map(single).join(" ")}); printf '%s\\n' "\${items[@]}"`);
}

// set -e conditional exceptions and normal non-zero exits.
for (let i = 0; i < 20; i++) {
  if (i % 2 === 0) add("set-e", `set -e; if false; then printf no; fi; printf 'ok-${i}\\n'`);
  else add("set-e", `set -e; false; printf 'unreachable-${i}\\n'`);
}

const textRows = ["alpha,1,red", "beta,2,blue", "alpha,3,green", "gamma,4,red", "delta,5,blue"];
for (let i = 0; i < 25; i++) {
  const pattern = ["alpha", "^beta", "red$", "[a-d]elta", "[0-9]", "^missing$"][i % 6];
  const option = ["-E", "-cE", "-oE", "-nE", "-iE"][i % 5];
  add("grep", `grep ${option} ${single(pattern)} data.txt`, { "data.txt": `${textRows.join("\n")}\n` });
}

for (let i = 0; i < 20; i++) {
  const from = ["alpha", "beta", "red", "[0-9]"][i % 4];
  const to = ["ALPHA", "BETA", "BLUE", "N"][i % 4];
  const global = i % 2 ? "g" : "";
  add("sed", `sed ${single(`s/${from}/${to}/${global}`)} data.txt`, { "data.txt": `${textRows.join("\n")}\n` });
}

for (let i = 0; i < 15; i++) {
  const column = (i % 3) + 1;
  add("awk", `awk -F, ${single(`{ print $${column} }`)} data.csv`, { "data.csv": `${textRows.join("\n")}\n` });
}

for (let i = 0; i < 10; i++) {
  const field = [".items[0].name", ".items[1].count", ".active", ".items | length", ".items[-1].name"][i % 5];
  const command = i < 5 ? `jq -r ${single(field)} data.json` : `yq -r ${single(field.replaceAll(".items", ".items"))} data.yaml`;
  const files = i < 5
    ? { "data.json": '{"active":true,"items":[{"name":"alpha","count":2},{"name":"beta","count":3}]}\n' }
    : { "data.yaml": "active: true\nitems:\n  - name: alpha\n    count: 2\n  - name: beta\n    count: 3\n" };
  add("json-yaml", command, files);
}

for (let i = 0; i < 10; i++) {
  const archive = i % 2 === 0 ? "tar" : "zip";
  const command = archive === "tar"
    ? "tar -cf archive.tar data.txt && tar -tf archive.tar"
    : "zip -q archive.zip data.txt && unzip -Z1 archive.zip";
  add("archives", command, { "data.txt": `archive-${i}\n` });
}

if (cases.length !== 300) throw new Error(`expected 300 cases, got ${cases.length}`);

const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 1024 * 1024, ...options });
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`${command} ${args.join(" ")} ended with ${result.signal}`);
  return result;
};

function ensureImage() {
  const inspect = run("docker", ["image", "inspect", IMAGE], { stdio: "ignore" });
  if (inspect.status === 0) return;
  const caBundle = process.env.NAELAO_CA_BUNDLE ?? "/etc/ssl/certs/ca-certificates.crt";
  const build = run("docker", ["build", "--secret", `id=ca_bundle,src=${caBundle}`, "-f", DOCKERFILE, "-t", IMAGE, FIXTURE_DIR], { stdio: "inherit" });
  if (build.status !== 0) throw new Error(`could not build isolated GNU Bash reference image (${build.status})`);
}

ensureImage();
const tempRoot = mkdtempSync(path.join(tmpdir(), "naelao-shell-compat-"));
chmodSync(tempRoot, 0o755);
try {
  for (const item of cases) {
    const caseDir = path.join(tempRoot, item.id);
    mkdirSync(caseDir, { recursive: true, mode: 0o777 });
    chmodSync(caseDir, 0o777);
    for (const [name, content] of Object.entries(item.files)) {
      if (name.includes("/") || name === "." || name === "..") throw new Error(`unsafe fixture path: ${name}`);
      const filePath = path.join(caseDir, name);
      writeFileSync(filePath, content, { mode: 0o644 });
      chmodSync(filePath, 0o644);
    }
  }
  const runner = cases.map((item) => [
    `cd /cases/${item.id} || exit 70`,
    `bash --noprofile --norc -c ${single(item.command)} >.stdout 2>.stderr`,
    `printf '%s\\n' "$?" >.exit`,
  ].join("\n")).join("\n");
  const runnerPath = path.join(tempRoot, "run-all.sh");
  writeFileSync(runnerPath, runner, { mode: 0o755 });
  chmodSync(runnerPath, 0o755);
  const execution = run("docker", [
    "run", "--rm", "--network", "none", "--memory", "128m", "--cpus", "1", "--pids-limit", "128",
    "--read-only", "--tmpfs", "/tmp:rw,nosuid,nodev,size=8m", "--user", "65534:65534",
    "--mount", `type=bind,src=${tempRoot},dst=/cases`, "--env", "LC_ALL=C",
    IMAGE, "--noprofile", "--norc", "-c", "source /cases/run-all.sh",
  ]);
  if (execution.status !== 0) throw new Error(`isolated GNU Bash runner failed (${execution.status}): ${execution.stderr}`);
  const generated = cases.map((item) => {
    const caseDir = path.join(tempRoot, item.id);
    const exitCode = Number(readFileSync(path.join(caseDir, ".exit"), "utf8").trim());
    return {
      id: item.id,
      category: item.category,
      command: item.command,
      files: item.files,
      stdout: readFileSync(path.join(caseDir, ".stdout"), "utf8"),
      stderr: readFileSync(path.join(caseDir, ".stderr"), "utf8"),
      exitCode,
    };
  });
  writeFileSync(OUTPUT, `${JSON.stringify({
    generatedBy: "scripts/gen-shell-compat.mjs",
    reference: "GNU Bash 5.2.37 in isolated Docker; LC_ALL=C; network disabled",
    image: IMAGE,
    imageDigest: "sha256:b8d61f2a2e6424fb50ebd5f4f2bfe24943dbf4bf139ef49c709ea7798090c94d",
    count: generated.length,
    cases: generated,
  }, null, 2)}\n`);
  console.log(`wrote ${generated.length} GNU Bash 5.2 cases to ${path.relative(ROOT, OUTPUT)}`);
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
