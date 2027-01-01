import { describe, expect, it, vi } from "vitest";
import { codeExec } from "./prebuilt/code-exec.js";

const bash = async (commands: string) => {
  const run = vi.fn(async () => ({ ok: true, output: { stdout: "done", exit_code: 0 }, tier: 6, duration_ms: 0, tokens_used: 0 }));
  const empty = { get: async () => null, head: async () => null, list: async () => ({ objects: [], truncated: false }) };
  const ctx = { env: { tenantId: "tenant", spaceId: "space", agentId: "agent", justBashEnabled: "true", scriptsBucket: empty, codeRunner: { run } }, run: async () => undefined };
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
});
