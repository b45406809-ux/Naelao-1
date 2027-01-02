import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appState, guestEnvironment, killProcessesForUid, runGuest, startApp, stopApp } from "./process-supervisor.mjs";

let root;
afterEach(async () => { if (root) await rm(root, { recursive: true, force: true }); root = undefined; });

async function addProcess(pid, uids) {
  const dir = join(root, String(pid));
  await mkdir(dir);
  await writeFile(join(dir, "status"), `Name:\ttest\nState:\tS (sleeping)\nUid:\t${uids.join("\t")}\n`);
}

describe("guest process cleanup", () => {
  it("preserves guest exit status and kills the whole process group at deadline", async () => {
    root = await mkdtemp(join(tmpdir(), "guest-empty-proc-"));
    const child = Object.assign(new EventEmitter(), { pid: 4242, stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn() });
    const spawnImpl = vi.fn(() => child);
    const completePromise = runGuest("/bin/bash", ["-lc", "printf guest; exit 7"], { id: "status-test", timeoutMs: 2_000,
      guestUid: 10001, procRoot: root, spawnImpl, killProcessGroup: vi.fn() });
    child.stdout.emit("data", Buffer.from("guest"));
    child.stdout.emit("end");
    child.emit("close", 7);
    const complete = await completePromise;
    expect(complete).toMatchObject({ stdout: "guest", status: 7 });
    const started = Date.now();
    const timedChild = Object.assign(new EventEmitter(), { pid: 5252, stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn() });
    const killed = [];
    await expect(runGuest("/bin/bash", ["-lc", "sleep 30 & wait"], { id: "deadline-test", timeoutMs: 100, guestUid: 10001, procRoot: root,
      spawnImpl: () => timedChild, killProcessGroup: (pid, signal) => { killed.push([pid, signal]); queueMicrotask(() => timedChild.emit("close", null)); } }))
      .rejects.toThrow("container_deadline_exceeded");
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(killed).toEqual([[5252, "SIGKILL"], [5252, "SIGKILL"]]);
  });

  it("kills every process with the dedicated guest uid, including detached sessions", async () => {
    root = await mkdtemp(join(tmpdir(), "guest-proc-"));
    await addProcess(101, [10001, 10001, 10001, 10001]);
    await addProcess(202, [10002, 10002, 10002, 10002]);
    const killed = [];
    await killProcessesForUid(10001, { procRoot: root, pause: async () => undefined,
      kill: async (pid, signal) => { killed.push([pid, signal]); await rm(join(root, String(pid)), { recursive: true, force: true }); } });
    expect(killed).toEqual([[101, "SIGKILL"]]);
    await expect(killProcessesForUid(10001, { procRoot: root, pause: async () => undefined, kill: vi.fn() })).resolves.toBeUndefined();
  });

  it("fails closed when a guest process remains after bounded cleanup attempts", async () => {
    root = await mkdtemp(join(tmpdir(), "guest-proc-stuck-"));
    await addProcess(101, [10001, 10001, 10001, 10001]);
    const kill = vi.fn();
    await expect(killProcessesForUid(10001, { procRoot: root, pause: async () => undefined, kill }))
      .rejects.toThrow("guest_process_cleanup_unverified");
    expect(kill).toHaveBeenCalledTimes(5);
  });
});

it("node in the guest trusts the system certificates", () => {
  expect(guestEnvironment().NODE_EXTRA_CA_CERTS).toBe("/etc/ssl/certs/ca-certificates.crt");
});

describe("an app a person is looking at", () => {
  const proc = async (entries) => {
    const root = await mkdtemp(join(tmpdir(), "proc-"));
    for (const [pid, session] of entries) {
      await mkdir(join(root, String(pid)));
      await writeFile(join(root, String(pid), "status"), "State:\tS (sleeping)\nUid:\t10001\t10001\t10001\t10001\n");
      await writeFile(join(root, String(pid), "stat"), `${pid} (node (dev) x) S 1 ${pid} ${session} 0 -1`);
    }
    return root;
  };

  it("is left running by the clean-up after a command, and nothing else is", async () => {
    const root = await proc([[50, 50], [51, 50], [60, 60]]);
    const killed = [];
    await killProcessesForUid(10001, { procRoot: root, keepSession: 50, kill: async pid => { killed.push(pid); await rm(join(root, String(pid)), { recursive: true }); }, pause: async () => {} });
    expect(killed).toEqual([60]);
  });

  it("replaces the one before it and refuses the harness's own port", () => {
    const spawned = [];
    const spawnImpl = (file, argv, options) => { spawned.push({ argv, env: options.env }); return { pid: undefined, once: () => {}, stdout: null, stderr: null }; };
    expect(() => startApp("npm run dev", 8080, { spawnImpl })).toThrow("app_port_invalid");
    expect(startApp("npm run dev", 3000, { spawnImpl })).toMatchObject({ running: true, port: 3000 });
    expect(spawned[0].env).toMatchObject({ PORT: "3000", HOST: "0.0.0.0" });
    expect(spawned[0].argv).toContain("--no-new-privs");
    stopApp();
    expect(appState()).toEqual({ running: false });
  });
});
