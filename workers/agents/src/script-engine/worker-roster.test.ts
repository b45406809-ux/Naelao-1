import { describe, expect, it } from "vitest";
import { constrainRosterCapabilities, findRosterWorker, WORKER_ROSTER, workerBrief } from "./worker-roster.js";
import { PREBUILT_SCRIPTS } from "./prebuilt/index.js";
import { decisionTools } from "./reasoner.js";
import { DEFAULT_NAELAO_AGENT } from "./profiles.js";

describe("specialist roster capability limits", () => {
  it("declares known worker profiles with a nonempty allowlist", () => {
    expect(WORKER_ROSTER.map(worker => worker.id)).toEqual(["coder", "researcher", "data", "browser", "apps", "comms", "writer"]);
    expect(WORKER_ROSTER.every(worker => worker.prebuilts.length > 0)).toBe(true);
  });

  it("makes every roster capability directly callable or gives it the exact guarded Naelao syntax", () => {
    const native = new Set(decisionTools(undefined).map(tool => tool.name));
    // The tool surface names the connector's bare operations `mcp.<name>`.
    const operations = new Set(Object.values(PREBUILT_SCRIPTS).flatMap(script => Object.keys(script.operations)
      .map(name => script.name === "mcp-connector" && !name.includes(".") ? `mcp.${name}` : name)));
    for (const worker of WORKER_ROSTER) {
      const brief = workerBrief(worker, "check the requested task");
      for (const name of worker.tools) {
        if (native.has(name)) continue;
        expect(operations.has(name), `${worker.id} advertises unknown operation ${name}`).toBe(true);
        expect(brief).toContain("naelao op <operation> --params '<JSON object>'");
        expect(brief).toContain(name);
      }
    }
  });

  it("only advertises helpers whose tools the default assistant actually has", () => {
    // A helper's families are cut down to the assistant's own list, so a missing one leaves it empty-handed.
    const installed = DEFAULT_NAELAO_AGENT.config.scripts.prebuilt;
    expect(installed).toContain("mcp-connector");
  });

  it("gives every worker that is told to use the shell a shell", () => {
    for (const worker of WORKER_ROSTER) {
      const usesShell = worker.shell.length > 0 || worker.tools.some(name => !["Read", "Edit"].includes(name));
      if (usesShell) expect(worker.prebuilts, `${worker.id} has no shell`).toContain("code-exec");
    }
    expect(PREBUILT_SCRIPTS["code-exec"]?.operations).toHaveProperty("Bash");
  });

  it("instructs researchers to verify changeable facts and cite fetched source URLs", () => {
    const researcher = findRosterWorker("researcher")!;
    const brief = workerBrief(researcher, "What are today's opening hours?");
    expect(brief).toContain("Search before you answer");
    expect(brief).toContain("for every fact that can change");
    expect(brief).toContain("read at least one source page");
    expect(brief).toContain("source URLs");
    expect(researcher.tools).toContain("search");
    expect(researcher.tools).toContain("fetch_page");
  });

  it("narrows default and resumed capabilities to the selected specialist", () => {
    const selected = { enabledPrebuilts: ["web-search", "code-exec", "workspace-admin"], selectedSkills: ["conversation-research-worker", "reusable-command-authoring"] };
    expect(constrainRosterCapabilities("researcher", selected)).toEqual({
      enabledPrebuilts: ["web-search", "code-exec"], selectedSkills: ["conversation-research-worker"],
    });
    expect(constrainRosterCapabilities("coder", { enabledPrebuilts: ["code-exec", "web-search"], selectedSkills: ["reusable-command-authoring"] }))
      .toEqual({ enabledPrebuilts: ["code-exec"], selectedSkills: ["reusable-command-authoring"] });
  });

  it("keeps unknown legacy roles unchanged and treats unknown roster names as missing", () => {
    const selection = { enabledPrebuilts: ["web-search"], selectedSkills: [] };
    expect(constrainRosterCapabilities("REVIEWER", selection)).toBe(selection);
    expect(findRosterWorker("missing")).toBeUndefined();
  });
});

describe("durable workflows have a worker", () => {
  it("lets the coder keep the workflow tools and names them in its brief", async () => {
    const { constrainRosterCapabilities, findRosterWorker, workerBrief } = await import("./worker-roster.js");
    const kept = constrainRosterCapabilities("coder", { enabledPrebuilts: ["dynamic-workflow", "browser-use"], selectedSkills: [] });
    expect(kept.enabledPrebuilts).toEqual(["dynamic-workflow"]);
    const coder = findRosterWorker("coder")!;
    expect(coder.use_for).toContain("workflow");
    expect(workerBrief(coder, "make a workflow")).toContain("workflow.create");
  });
});
