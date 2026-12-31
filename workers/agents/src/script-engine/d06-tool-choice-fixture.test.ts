import { describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decisionInstructions, decisionTools } from "./reasoner";
import { composeUniversalPrompt, defaultManifest, PLANNER_COORDINATION_LINES, WORKER_PROTOCOL } from "./prompt-assembly";
import { framePlannerFirstGoal, PLANNER_FIRST_PROTOCOL, PLANNER_TOOL_NAMES } from "./planner-first";
import { ScriptToolSurface } from "./tool-surface";
import { DEFAULT_NAELAO_AGENT } from "./profiles";
import { UNIVERSAL_PLANNER_PREBUILTS } from "./agent-topology";

// D06.8.13 drift guard: tests/eval-datasets/tool-choice-prompt-v2.json must equal, for BOTH roles, what production sends
// on a first decision step, built from source: the system prompt (reasoner.ts + prompt-assembly.ts), the decision tools
// filtered by the run's real availableOperations (a ScriptToolSurface built the way NaelaoAgentDO.ts builds it), and the
// task framing (planner-first.ts framePlannerFirstGoal, as NaelaoAgentDO.ts line ~8448 applies it). Refresh after an
// intended source change: UPDATE_TOOL_CHOICE_FIXTURE=1 npx vitest run d06-tool-choice-fixture
const FIXTURE = join(__dirname, "../../../../tests/eval-datasets/tool-choice-prompt-v2.json");
const MODEL = "z-ai/glm-5.3-flash";
/** Placeholder for the task text in the framing template; the bench substitutes each row's input. */
const TASK_PLACEHOLDER = "{{TASK}}";

type Role = "planner" | "worker";
type ToolSurfaceEnv = ConstructorParameters<typeof ScriptToolSurface>[0];

/** A minimal engine env: the surface reads only identity fields and the skill bucket at construction. */
function surfaceEnv(): ToolSurfaceEnv {
  return { scriptsBucket: {}, spaceId: "fixture-space", tenantId: "fixture-tenant", agentId: "fixture-agent", maxTier: 6 } as unknown as ToolSurfaceEnv;
}

/** The operations a run is offered, as NaelaoAgentDO.ts builds the surface. A planner gets the full configured prebuilt
 * list with plannerScope; a leaf worker gets that list minus the planner-only prebuilts and no plannerScope. */
function availableOperationsFor(role: Role, scope: "space" | "project" = "space"): string[] {
  const configured = DEFAULT_NAELAO_AGENT.config.scripts.prebuilt;
  if (role === "planner") {
    return new ScriptToolSurface(surfaceEnv(), configured, { plannerScope: scope, assistantRole: scope === "space" ? "space_assistant" : "project_assistant", role: "DEV_OPERATOR" }).availableOperations();
  }
  const workerPrebuilts = configured.filter((name) => !(UNIVERSAL_PLANNER_PREBUILTS as readonly string[]).includes(name));
  return new ScriptToolSurface(surfaceEnv(), workerPrebuilts, { assistantRole: "worker", role: "DEV_OPERATOR" }).availableOperations();
}

/** Mirrors reasoner.ts: with a manifest the kernel is decisionInstructions for the role, with no business, no
 * founder directives and no catalog), wrapped by composeUniversalPrompt. The role also changes the
 * agent_archetype layer ("Role: <role>"). */
function productionFixtureFromSource(role: Role) {
  const availableOperations = availableOperationsFor(role);
  const system = composeUniversalPrompt({ manifest: defaultManifest(role), planner: role === "planner", protocol: decisionInstructions(role === "planner") });
  const tools = decisionTools(MODEL, availableOperations).map((tool) => ({
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }));
  const framing = { template: framePlannerFirstGoal(TASK_PLACEHOLDER, { worker: role === "worker" }) };
  return {
    role,
    source: "workers/agents/src/script-engine: reasoner.ts decisionTools + tool-surface.ts availableOperations + prompt-assembly.ts + planner-first.ts; surface built as do/NaelaoAgentDO.ts does",
    operations: availableOperations.filter((name) => ["Bash", "Read", "Edit", "Write", "Glob", "Grep", "Delegate", "Naelao", "Discover", "ui.render", "AskUser"].includes(name)),
    system,
    tools,
    framing,
  };
}

function fixtureFromSource() {
  return { planner: productionFixtureFromSource("planner"), worker: productionFixtureFromSource("worker") };
}

/** The committed fixture: the structural checks below read what the bench sends, not a rebuild of it. */
const committed = () => JSON.parse(readFileSync(FIXTURE, "utf8")) as ReturnType<typeof fixtureFromSource>;

const toolNames = (tools: Array<{ function: { name: string } }>) => tools.map((tool) => tool.function.name);

describe("D06.8.13 production first-step fixture", () => {
  it("matches the planner and worker system prompt, decision tools and task framing built from source", () => {
    const fromSource = fixtureFromSource();
    if (process.env.UPDATE_TOOL_CHOICE_FIXTURE === "1") writeFileSync(FIXTURE, `${JSON.stringify(fromSource, null, 2)}\n`);
    expect(JSON.parse(readFileSync(FIXTURE, "utf8"))).toEqual(fromSource);
  });

  it("offers the planner only the coordination surface: no Bash and no Edit, with Show from ui.render and AskUser", () => {
    const names = toolNames(committed().planner.tools);
    expect(names).toContain("AskUser");
    expect(names).toContain("Delegate");
    expect(names).toContain("Naelao");
    expect(names).toContain("Show");
    expect(names).toContain("Discover");
    expect(names).not.toContain("Bash");
    expect(names).not.toContain("Edit");
  });

  it("offers the worker its execution tools and not the planner-only Delegate, Naelao, Discover or Show", () => {
    const names = toolNames(committed().worker.tools);
    expect(names).toEqual(expect.arrayContaining(["Bash", "AskUser", "Read", "Edit", "Glob", "Grep"]));
    expect(names).not.toContain("Delegate");
    expect(names).not.toContain("Naelao");
    expect(names).not.toContain("Discover");
    expect(names).not.toContain("Show");
  });

  it("gives a space planner and a project planner the same decision tools", () => {
    const space = decisionTools(MODEL, availableOperationsFor("planner", "space")).map((tool) => tool.name);
    const project = decisionTools(MODEL, availableOperationsFor("planner", "project")).map((tool) => tool.name);
    expect(project).toEqual(space);
  });

  it("frames the task the way production does: planner contract for the planner, execution contract for the worker", () => {
    const { planner, worker } = committed();
    expect(planner.framing.template).toContain("<planner_first_contract>");
    expect(planner.framing.template).toContain(`<user_request>\n${TASK_PLACEHOLDER}\n</user_request>`);
    expect(worker.framing.template).toContain("<worker_execution_contract>");
    expect(worker.framing.template).toContain(`<assigned_task>\n${TASK_PLACEHOLDER}\n</assigned_task>`);
    expect(planner.framing.template).not.toContain("<assigned_task>");
    expect(worker.framing.template).not.toContain("<user_request>");
  });

  // W1 close-out Step 1 changed this invariant on purpose: the planner gets its protocol block and the worker gets
  // WORKER_PROTOCOL. Each also gets the decision instructions for the tools it has; nothing else differs.
  it("the planner and worker systems differ only in the role layer, the role protocol block and the role's instructions, so a drift in either source is caught separately", () => {
    const { planner, worker } = committed();
    expect(planner.system).toContain("Role: planner");
    expect(worker.system).toContain("Role: worker");
    const escapeXml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const plannerBlock = escapeXml(`${PLANNER_COORDINATION_LINES}\n\n${PLANNER_FIRST_PROTOCOL}`);
    expect(planner.system).toContain(plannerBlock);
    expect(worker.system).toContain(escapeXml(WORKER_PROTOCOL));
    expect(planner.system.replace("Role: planner", "Role: worker").replace(plannerBlock, escapeXml(WORKER_PROTOCOL))
      .replace(escapeXml(decisionInstructions(true)), escapeXml(decisionInstructions(false)))).toBe(worker.system);
  });
});

// Drift guard for the planner prompt's tool sentence: it must name exactly the decision tools the planner is offered,
// derived from the same availableOperations the fixture uses, so adding or removing a planner tool fails here.
const DECISION_TOOL_NAMES = ["Bash", "AskUser", "Read", "Edit", "Glob", "Grep", "Delegate", "Naelao", "Show", "Picture", "Speak", "Discover"];

describe("planner prompt names the tools the planner is offered", () => {
  const offered = () => decisionTools(MODEL, availableOperationsFor("planner")).map((tool) => tool.name).sort();

  it("PLANNER_TOOL_NAMES is exactly the planner's decision tools", () => {
    expect([...PLANNER_TOOL_NAMES].sort()).toEqual(offered());
  });

  it("the planner prompt's 'Your tools are' sentence names exactly the offered tools", () => {
    const sentence = PLANNER_FIRST_PROTOCOL.match(/Your tools are[\s\S]*?coordination\./)?.[0];
    expect(sentence).toBeDefined();
    const named = DECISION_TOOL_NAMES.filter((name) => new RegExp(`\\b${name}\\b`).test(sentence!)).sort();
    expect(named).toEqual(offered());
  });

  it("describes Show in one clause", () => {
    expect(PLANNER_FIRST_PROTOCOL).toContain("Show to put a table, chart, diff or card on screen");
  });
});
