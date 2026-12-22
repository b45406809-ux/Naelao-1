#!/usr/bin/env node
// D14-16 SEC-TENANT: on staging, a second product user must get nothing from another user's business Space.
// Routes come from the paths the shell calls. Needs two signed-in product users; the first owns the Space:
//   API=https://<router>/v1 SPACE_ID= PROJECT_ID= OWNER_TOKEN= OWNER_USER= OTHER_TOKEN= OTHER_USER= node infra/scripts/sec-tenant-sweep.mjs
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const env = (name) => { const value = process.env[name]; if (!value) { console.error(`set ${name}`); process.exit(2); } return value; };
const API = env("API"), SPACE = env("SPACE_ID"), PROJECT = env("PROJECT_ID");
const owner = [env("OWNER_TOKEN"), env("OWNER_USER")], other = [env("OTHER_TOKEN"), env("OTHER_USER")];
if (/\/\/(api\.)?naelao\.com/.test(API)) { console.error("staging only"); process.exit(2); }

const INTERPOLATION = /\$\{(?:[^{}]|\{[^{}]*\})*\}/g;
function shellPaths(dir, found = new Set()) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) { shellPaths(file, found); continue; }
    if (!/\.tsx?$/.test(entry.name) || entry.name.includes(".test.")) continue;
    for (const match of readFileSync(file, "utf8").matchAll(/`\/v1\/spaces\/((?:\$\{(?:[^{}]|\{[^{}]*\})*\}|[^`?$\s])+)/g)) {
      found.add(match[1].replace(INTERPOLATION, ":p").replace(/(?<!\/):p$/, "").replace(/\/$/, ""));
    }
  }
  return found;
}
const fill = (path) => path.split("/").map((part, i, parts) =>
  part !== ":p" ? part.split("${")[0] : i === 0 ? SPACE : parts[i - 1] === "projects" ? PROJECT : randomUUID()).join("/");
const call = async (method, path, user) => (await fetch(`${API}/spaces/${path}`, {
  method, redirect: "manual", signal: AbortSignal.timeout(60_000),
  headers: { "content-type": "application/json", authorization: `Bearer ${user[0]}`, "x-naelao-end-user-id": user[1] },
  ...(method === "GET" ? {} : { body: "{}" }),
})).status;

const paths = [...shellPaths("apps/shell/src")].sort();
const leaks = [];
let readable = 0, writes = 0;
for (const path of paths) {
  const url = fill(path);
  if (await call("GET", url, owner) < 300) {
    readable += 1;
    const status = await call("GET", url, other);
    if (status < 300) leaks.push(`GET ${path} ${status}`);
  }
  // Redeeming an invitation is the one thing a non-member does; DELETE is left out so a failure destroys nothing.
  if (path.includes("redeem") || path.endsWith("member-invitations")) continue;
  for (const method of ["POST", "PATCH"]) {
    writes += 1;
    const status = await call(method, url, other);
    if (status < 300) leaks.push(`${method} ${path} ${status}`);
  }
}
console.log(`owner-readable routes: ${readable}; write requests by the other user: ${writes}; leaks: ${leaks.length}`);
for (const leak of leaks) console.log(leak);
// A sweep that reads nothing as the owner proves nothing.
process.exit(leaks.length || readable === 0 ? 1 : 0);
