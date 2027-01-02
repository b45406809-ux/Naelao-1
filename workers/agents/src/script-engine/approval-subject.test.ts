import { describe, expect, it } from "vitest";
import { approvalSubjectForAction } from "./loop";

const subject = (commands: string) => approvalSubjectForAction("Bash", { commands }).name;
const naelao = (command: string) => approvalSubjectForAction("Naelao", { command }).name;

describe("Bash approval subject", () => {
  it("does not gate read-only web commands whose URL or arguments contain platform words", () => {
    expect(subject("curl -s https://endoflife.date/api/python.json | jq '.[0:3]'")).toBe("Bash");
    expect(subject("fetch-md https://endoflife.date/api/nodejs.json 2>&1 | head -c 600")).toBe("Bash");
    expect(subject("grep -r document src/ | head")).toBe("Bash");
    expect(subject("avos script run web-search search --params '{\"query\":\"x\"}' | head -c 2000")).toBe("Bash");
    expect(subject("naelao web-search search --params '{\"query\":\"Python latest\"}'")).toBe("Bash");
    expect(subject("cat > a.py << 'EOF'\nprint(1)\nEOF\npython3 a.py")).toBe("Bash");
  });

  it("still gates platform commands in command position, behind wrappers, or in unanalyzable shapes", () => {
    for (const command of [
      "stripe charges create --amount 5",
      "echo hi && mail send --to x@example.com",
      "ls | xargs api delete",
      "timeout 5 api get /x",
      "X=1 api post /y",
      "sh -c 'api get /x'",
      "echo \"$(api get /x)\"",
      "avos script run stripe charge --params '{}'",
      "naelao stripe charge --params '{}'",
    ]) expect(subject(command), command).toBe("Bash.platform_commands");
    expect(naelao(`op mail.send --params '{"id":"draft-1"}'`)).toBe("mail.send");
  });
});

describe("Naelao approval subject", () => {
  it("does not ask before read-only or rejected CLI commands, but gates goal plans", () => {
    expect(naelao("goal status --task t1")).toBe("Bash");
    expect(naelao("goal plan --json '{}'")).toBe("Bash.platform_commands");
    // A valid plan is judged as the planning operation itself (trusted by default), even when its
    // quoted text contains shell punctuation.
    expect(naelao(`goal plan --json '{"objective":"tour; stops (x)","tasks":[{"id":"t1","title":"a","subtask_spec":"b"}]}'`)).toBe("engine.plan_and_delegate_goal");
  });
});

describe("goal plan with apostrophes in its JSON", () => {
  it("is judged as the goal-plan operation, and a trailing command is not", async () => {
    const { approvalSubjectForAction } = await import("./loop.js");
    const { directGoalPlanCommand } = await import("./virtual-cli.js");
    const json = JSON.stringify({ objective: "Plan a tour; save as tour.md", tasks: [{ id: "r", task: "Pick 3 'surprise' stops, it's for tomorrow" }] });
    const command = `goal plan --json '${json}'`;
    expect(approvalSubjectForAction("Naelao", { command }).name).toBe("engine.plan_and_delegate_goal");
    expect(directGoalPlanCommand(command)).toMatchObject({ objective: "Plan a tour; save as tour.md" });
    expect(directGoalPlanCommand(`${command}; rm -rf x`)).toBeUndefined();
    expect(directGoalPlanCommand(`goal plan --json '{"objective":"x"}'`)).toBeUndefined();
  });
  it("routes ext:web-search to the read-only search operation", async () => {
    const { interceptPlatformCli } = await import("./virtual-cli.js");
    expect(interceptPlatformCli("ext:web-search search hidden gems Paris")).toEqual({ operation: "search", params: { query: "hidden gems Paris" } });
    expect(interceptPlatformCli("ext:web-search fetch https://example.com/a")).toEqual({ operation: "fetch_page", params: { url: "https://example.com/a" } });
  });

  it("reads a job's status from a script without asking, but not alongside a command that acts", () => {
    const names = new Set(["environment.status", "environment.execute"]);
    const scripted = (commands: string) => approvalSubjectForAction("Bash", { commands }, names).name;
    expect(scripted("naelao op environment.status --params '{}' 2>&1 | head -100; echo EXIT:$?")).toBe("Bash");
    expect(scripted("naelao op environment.status --params '{}'; naelao op environment.execute --params '{}'")).toBe("Bash.platform_commands");
  });
});

describe("code.execute_bash is the same command as Bash", () => {
  it.each(["ls -la", "git clone https://github.com/octocat/Hello-World.git", "curl -d a=1 https://example.com/x", "mail send --to a@example.com"])("judged alike: %s", (commands) => {
    expect(approvalSubjectForAction("code.execute_bash", { commands })).toEqual(approvalSubjectForAction("Bash", { commands }));
  });
});
