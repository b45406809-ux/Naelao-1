import { describe, expect, it, vi } from "vitest";
import { codeExec } from "./prebuilt/code-exec.js";

const bash = async (commands: string, env: Record<string, unknown> = {}) => {
  const run = vi.fn(async () => ({ ok: true, output: { stdout: "done", exit_code: 0 }, tier: 6, duration_ms: 0, tokens_used: 0 }));
  const empty = { get: async () => null, head: async () => null, list: async () => ({ objects: [], truncated: false }) };
  const ctx = { env: { tenantId: "tenant", spaceId: "space", agentId: "agent", justBashEnabled: "true", scriptsBucket: empty, codeRunner: { run }, ...env }, run: async () => undefined };
  await codeExec.operations["Bash"]!({ commands }, ctx as never);
  return run;
};

describe("a command that needs the cloud computer", () => {
  it.each([
    "git clone --depth 1 https://github.com/octocat/Hello-World.git",
    "git clone --depth 1 https://github.com/octocat/Hello-World.git && cd Hello-World && git log -1",
    "mkdir -p repo && cd repo && git init",
    "export CI=1; npm view left-pad version | tee version.txt",
    "set -e\ngit init\nchmod +x run.sh",
  ])("reaches it with the shell words around it: %s", async (command) => {
    expect(await bash(command)).toHaveBeenCalledOnce();
  });

  it("still refuses a word that runs something the container does not have", async () => {
    await expect(bash("git status && naelao help")).rejects.toThrow("cannot run inside the selected native runtime");
  });

  it("says in plain words what is needed, where to turn it on and who can", async () => {
    await expect(bash("git clone https://github.com/octocat/Hello-World.git", { maxTier: 5 })).rejects.toThrow(
      /needs the cloud computer.*owner or a Space admin.*What it may run on.*A computer of its own/);
  });
});

describe("a script that has to move from the quick sandbox to the cloud computer", () => {
  it("takes its file with it", async () => {
    const seen: string[] = [];
    const run = vi.fn(async (params: { tier: number; args: Record<string, unknown> }) => {
      if (params.tier !== 6) return { ok: false, error: "No such module \"node:child_process\"", tier: 2, duration_ms: 0, tokens_used: 0 };
      seen.push(String(params.args["commands"]));
      return { ok: true, output: { stdout: "done", exit_code: 0 }, tier: 6, duration_ms: 0, tokens_used: 0 };
    });
    const empty = { get: async () => null, head: async () => null, put: async () => ({}), list: async () => ({ objects: [], truncated: false }) };
    const ctx = { env: { tenantId: "tenant", spaceId: "space", agentId: "agent", justBashEnabled: "true", scriptsBucket: empty, codeRunner: { run } }, run: async () => undefined };
    await codeExec.operations["Bash"]!({ commands: "node -e \"require('child_process').execSync('git --version') // é\"" }, ctx as never);
    const command = seen[0]!;
    const path = /node '?(\/workspace\/\.naelao\/tmp\/[^ ';]+)/.exec(command)?.[1];
    expect(path).toBeDefined();
    const written = new RegExp(`echo ([A-Za-z0-9+/=]+) \\| base64 -d > '${path!.replaceAll(".", "\\.")}'`).exec(command);
    expect(Buffer.from(written![1]!, "base64").toString("utf8")).toContain("execSync('git --version') // é");
  });
});

describe("showing a running app", () => {
  const run = vi.fn(async (_params: { name: string; tier: number; args: Record<string, unknown> }) => ({ ok: true, output: { running: true }, tier: 6, duration_ms: 0, tokens_used: 0 }));
  const ctx = (env: Record<string, unknown>) => ({ env: { tenantId: "tenant", spaceId: "space", agentId: "agent", projectId: "project", maxTier: 6, codeRunner: { run }, ...env }, run: async () => undefined }) as never;

  it("starts it on the project's computer, only for a bot that may use one", async () => {
    expect(() => codeExec.operations["app.preview"]!({ commands: "npm run dev", port: 3000 }, ctx({ maxTier: 5 }))).toThrow("container_execution_ceiling_exceeded");
    expect(() => codeExec.operations["app.preview"]!({ commands: "npm run dev", port: 8080 }, ctx({}))).toThrow("port is required");
    expect(run).not.toHaveBeenCalled();
    await codeExec.operations["app.preview"]!({ commands: "npm run dev", port: 3000 }, ctx({}));
    expect(run.mock.calls[0]![0]).toMatchObject({ name: "app.start", tier: 6, args: { commands: "npm run dev", port: 3000 } });
  });
});
