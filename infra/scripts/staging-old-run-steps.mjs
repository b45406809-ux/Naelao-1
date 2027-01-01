// One-off (owner, 2026-12-31): remove the saved bot steps on STAGING that may hold secrets. Staging is fixed in this
// file and cannot be chosen. It counts by default and deletes only with --apply.
//   node infra/scripts/staging-old-run-steps.mjs --before 2026-12-31T22:56:53Z [--id <object id>] [--apply]
// Needs CLOUDFLARE_API_TOKEN. With --id only those objects are touched, for a trial on a test account (names are keyed hashes,
// so read the id from the object's request log). --name takes a full object name.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const SCRIPT = "naelao-agents-staging", TEMP = "naelao-old-steps-staging-temp";
const args = process.argv.slice(2);
const values = (flag) => args.flatMap((arg, i) => arg === flag && args[i + 1] ? [args[i + 1]] : []);
const before = Date.parse(values("--before")[0] ?? "");
if (!Number.isFinite(before) || before > Date.now()) throw new Error("--before <past ISO time> is required");
const names = values("--name"), only = values("--id"), apply = args.includes("--apply");
const folder = fileURLToPath(new URL("./staging-old-run-steps/", import.meta.url));
const api = async (path) => {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, { headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}` } });
  const body = await response.json();
  if (!body.success) throw new Error(`Cloudflare ${path.split("?")[0]} ${response.status}`);
  return body;
};
const wrangler = (command, input) => execFileSync("npx", ["wrangler", ...command], { cwd: folder, input, encoding: "utf8" });

const account = process.env.CLOUDFLARE_ACCOUNT_ID ?? (await api("/accounts")).result[0].id;
const ids = [...only];
if (!names.length && !only.length) {
  const namespace = (await api(`/accounts/${account}/workers/durable_objects/namespaces?per_page=1000`)).result
    .find((entry) => entry.script === SCRIPT && entry.class === "NaelaoAgentDO");
  if (!namespace) throw new Error("staging agent namespace not found");
  for (let cursor = ""; ;) {
    const page = await api(`/accounts/${account}/workers/durable_objects/namespaces/${namespace.id}/objects?limit=1000${cursor ? `&cursor=${cursor}` : ""}`);
    ids.push(...page.result.filter((object) => object.hasStoredData !== false).map((object) => object.id));
    cursor = page.result_info?.cursor ?? "";
    if (!cursor || !page.result.length) break;
  }
}
console.log(`${names.length || ids.length} agent objects, ${apply ? "DELETING" : "counting"} steps before ${new Date(before).toISOString()}`);

const token = randomBytes(32).toString("base64url");
try {
  const url = /https:\/\/\S+\.workers\.dev/.exec(wrangler(["deploy"]))?.[0];
  if (!url) throw new Error("temporary Worker has no address");
  wrangler(["secret", "put", "TOKEN"], token);
  const call = async (body) => {
    for (let attempt = 0; ; attempt += 1) {
      const response = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
      if (response.ok) return (await response.json()).results;
      // A new address and secret take a moment to reach the edge.
      if (attempt >= 12) throw new Error(`temporary Worker answered ${response.status}`);
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  };
  const total = { run_traces: 0, run_stream: 0, objects_with_old_steps: 0, failed: 0 };
  const list = names.length ? names : ids, key = names.length ? "names" : "ids";
  for (let i = 0; i < list.length; i += 20) {
    for (const result of await call({ [key]: list.slice(i, i + 20), before, apply })) {
      if (result.status !== 200) { total.failed += 1; console.log("failed", result.target, result.status, result.error ?? ""); continue; }
      total.run_traces += result.run_traces;
      total.run_stream += result.run_stream;
      if (result.run_traces + result.run_stream) { total.objects_with_old_steps += 1; console.log("old", result.target, result.run_traces, result.run_stream); }
    }
  }
  console.log(JSON.stringify(total));
  if (total.failed) process.exitCode = 1;
} finally {
  wrangler(["delete", "--name", TEMP, "--force"]);
  console.log("temporary Worker deleted");
}
