import { describe, expect, it, vi } from "vitest";
import { classifyExecutionRoute } from "../execution-ladder.js";
import { codeExec } from "./code-exec.js";

const command = "bash -c 'printf %s naelao-container-smoke-v1'";

function fixture(maxTier: 1 | 6) {
  const run = vi.fn(async (_request: unknown) => ({
    ok: true,
    output: { stdout: "naelao-container-smoke-v1", exit_code: 0 },
    tier: 6,
    actual_tier: 6,
    engine: "container",
    duration_ms: 1,
    tokens_used: 0,
  }));
  const get = vi.fn(async (_key: string) => null);
  const ctx = {
    env: {
      tenantId: "qa-tenant",
      spaceId: "qa-space",
      projectId: "qa-project",
      agentId: "qa-bot",
      userId: "qa-owner",
      runId: "qa-smoke-1",
      maxTier,
      justBashEnabled: true,
      scriptsBucket: { get },
      codeRunner: { run },
    },
    run: async () => undefined,
  };
  return { run, ctx: ctx as never };
}

describe("staging smoke payload rehearsal (mock runner)", () => {
  it("keeps printf virtual but sends the fixed Bash probe to the native runner", async () => {
    expect(
      classifyExecutionRoute("printf %s naelao-container-smoke-v1").tier
    ).toBe(1);
    expect(classifyExecutionRoute(command)).toMatchObject({
      tier: 6,
      engine: "container",
    });
    const { run, ctx } = fixture(6);
    await expect(
      codeExec.operations["code.execute_bash"](
        { commands: command, timeout: 10 },
        ctx
      )
    ).resolves.toMatchObject({
      stdout: "naelao-container-smoke-v1",
      exit_code: 0,
      actual_tier: 6,
    });
    expect(run).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        name: "code-exec.execute_bash",
        projectId: "qa-project",
        tier: 6,
        args: { commands: command, timeout: 10 },
      })
    );
  });

  it("does not dispatch the same probe above the Bot's execution ceiling", async () => {
    const { run, ctx } = fixture(1);
    await expect(
      codeExec.operations["code.execute_bash"](
        { commands: command, timeout: 10 },
        ctx
      )
    ).rejects.toThrow("above this project's execution ceiling");
    expect(run).not.toHaveBeenCalled();
  });
});
