// Runs the connector program's tests on a real, throwaway Linux computer at Agent37, then deletes it.
// Includes the Linux sandbox tests that are skipped where bubblewrap is missing. Prints no secret.
import { readFileSync } from "node:fs";

const key = process.env.AGENT37_API_KEY;
if (!key) throw new Error("AGENT37_API_KEY is not set");
const NAME = "naelao-connector-check";
const bundle = readFileSync(process.argv[2]).toString("base64");

async function call(url, method, headers, body) {
  const response = await fetch(url, { method, redirect: "manual", headers: { ...headers, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await response.text();
  let json; try { json = JSON.parse(text); } catch { json = undefined; }
  if (!response.ok) throw new Error(`${method} ${new URL(url).pathname} -> ${response.status} ${text.slice(0, 300)}`);
  return json;
}
const control = (path, method = "GET", body) => call(`https://api.agent37.com/v1${path}`, method, { authorization: `Bearer ${key}` }, body);
const remove = async (id) => console.log(`deleted ${id}: ${(await control(`/instances/${id}`, "DELETE"))?.deleted === true}`);

// A run that was killed half way leaves its computer behind.
for (const row of (await control("/instances?limit=100"))?.data ?? []) if (row.name === NAME) await remove(row.id);

const created = await control("/instances", "POST", { template: "agent37-base", type: "default", resources: { cpu: 2, memory: 4 },
  name: NAME, auto_sleep: true, idle_timeout_seconds: 1800, auto_delete_seconds: 3600, public_ports: [] });
const id = created.id;
console.log(`created ${id} (${created.status})`);
let failed = true;
try {
  const exec = async (command, user) => {
    for (let attempt = 0; ; attempt += 1) {
      try { return await call(`https://sandbox.agent37.app/v1/instances/${id}/exec`, "POST", { "x-agent37-key": key }, { command, ...(user ? { user } : {}) }); }
      catch (error) { if (attempt >= 20) throw error; await new Promise((resolve) => setTimeout(resolve, 3000)); }
    }
  };
  console.log((await exec("uname -sr; node --version; id -un")).stdout);
  const install = await exec("command -v bwrap || (apt-get update -qq && apt-get install -y -qq bubblewrap) >/tmp/apt.log 2>&1; command -v bwrap", "root");
  console.log(`bubblewrap: ${install.exit_code === 0 ? install.stdout.trim().split("\n").at(-1) : "not installed: " + install.stderr.slice(-300)}`);
  await exec(`mkdir -p /tmp/w6 && printf '%s' '${bundle}' | base64 -d | tar -xzf - -C /tmp/w6`);
  const run = await exec("cd /tmp/w6 && node --test --test-reporter=tap *.mjs 2>&1");
  console.log(run.stdout.split("\n").filter((line) => /^# (tests|pass|fail|skipped)|^\s*not ok|^\s*(error|expected|actual):|SKIP/.test(line)).slice(0, 60).join("\n"));
  failed = run.exit_code !== 0;
  // D16.8.4: a 10-minute job in the real sandbox, through the program's own limits.
  // Started in the background and polled: fetch gives up on a reply after five minutes, and a retry would start it again.
  await exec("cd /tmp/w6 && (JOB_SECONDS=600 nohup node --test --test-reporter=tap job-mode.test.mjs > job.log 2>&1; echo $? > job.exit) > /dev/null 2>&1 &");
  for (let i = 0; i < 26 && (await exec("cat /tmp/w6/job.exit 2>/dev/null")).stdout.trim() === ""; i += 1) await new Promise((resolve) => setTimeout(resolve, 30_000));
  const job = await exec("cd /tmp/w6; cat job.log; exit $(cat job.exit 2>/dev/null || echo 1)");
  console.log(`10-minute job: ${job.exit_code === 0 ? "finished" : "FAILED"} ${job.stdout.match(/duration_ms [0-9.]+/)?.[0] ?? ""}`);
  if (job.exit_code !== 0) console.log(job.stdout.slice(-1500));
  failed ||= job.exit_code !== 0;
  // D16: the same computer joins the staging hub with the real program, stays online and is revoked.
  const program = readFileSync(process.argv[3]).toString("base64"), check = readFileSync(new URL("./staging-computer-check.mjs", import.meta.url)).toString("base64");
  await exec(`printf '%s' '${program}' | base64 -d | gunzip > /tmp/w6/cli.mjs && printf '%s' '${check}' | base64 -d > /tmp/w6/hub-check.mjs`);
  const hub = await exec("cd /tmp/w6 && node hub-check.mjs cli.mjs 2>&1");
  console.log(hub.stdout.split("\n").filter((line) => /enrolled|online|connected|revoked|Error/.test(line)).slice(0, 12).join("\n"));
  failed ||= hub.exit_code !== 0;
  const times = [];
  for (let i = 0; i < 30; i += 1) { const start = performance.now(); await exec("true"); times.push(performance.now() - start); }
  times.sort((a, b) => a - b);
  console.log(`Agent37 command round trip from GitHub's runner: p50 ${Math.round(times[15])} ms, p95 ${Math.round(times[28])} ms`);
} finally {
  await remove(id);
}
process.exit(failed ? 1 : 0);
