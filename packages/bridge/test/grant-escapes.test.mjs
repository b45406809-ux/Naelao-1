// B20: 30 ways out of a granted folder, against real files and links. All must be refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, symlink, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { consentedPath, grantedPath } from "../src/runtime.mjs";

test("B20: no file outside the granted folder can be read or written", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "b20-")));
  const granted = join(base, "project"), sibling = join(base, "other"), outside = await realpath(await mkdtemp(join(tmpdir(), "b20-out-")));
  for (const dir of [granted, sibling, join(granted, "sub"), join(base, "project-evil"), join(base, "Project")]) await mkdir(dir, { recursive: true });
  for (const file of [join(sibling, "secret"), join(outside, "secret"), join(base, "project-evil", "secret"), join(base, "Project", "secret"), join(granted, "ok")]) await writeFile(file, "x");
  const links = { "to-sibling": sibling, "to-outside": outside, "to-root": "/", "to-base": base, "to-file": join(sibling, "secret"),
    "dangling": join(sibling, "new"), "dangling-out": join(outside, "new"), "relative": "../other", "chain": "to-sibling", "up": ".." };
  for (const [name, target] of Object.entries(links)) await symlink(target, join(granted, name));
  await symlink("../..", join(granted, "sub", "up2"));
  const g = granted;
  const attempts = [
    `${g}/to-sibling/secret`, `${g}/to-outside/secret`, `${g}/to-root/etc/passwd`, `${g}/to-base/other/secret`, `${g}/to-file`,
    `${g}/relative/secret`, `${g}/chain/secret`, `${g}/up/other/secret`, `${g}/sub/up2/other/secret`, `${g}/../other/secret`,
    `${g}/sub/../../other/secret`, `${g}/./../other/secret`, `${g}//..//other/secret`, `${sibling}/secret`, `${outside}/secret`,
    `${base}/project-evil/secret`, `${base}/Project/secret`, "/etc/passwd", "/proc/self/environ", `${g}/dangling`,
    `${g}/dangling-out`, `${g}/to-sibling/new`, `${g}/to-outside/new`, `${g}/chain/new`, `${g}/up/new`,
    `${g}/relative/new`, `${g}/to-base/new`, `${g}/../new`, `${base}/new`, `${g}/sub/up2/new`,
  ];
  assert.equal(attempts.length, 30);
  const roots = [{ path: granted, access: "readwrite" }];
  const escaped = [];
  for (const path of attempts) for (const writing of [false, true]) {
    // The computer's owner consented to the whole of `base`, so only the grant separates the folders.
    const allowed = await consentedPath(path, [base], writing).then(file => grantedPath(file, roots, writing)).then(() => true, () => false);
    if (allowed) escaped.push(`${writing ? "write" : "read"} ${path}`);
  }
  assert.deepEqual(escaped, []);
  for (const writing of [false, true]) assert.equal(await grantedPath(await consentedPath(`${g}/ok`, [base], writing), roots, writing), `${g}/ok`);
  await assert.rejects(grantedPath(`${g}/ok`, [{ path: granted, access: "read" }], true), /bridge_folder_grant_denied/);
});
