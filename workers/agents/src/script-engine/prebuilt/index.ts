import { packageAuthoring } from "./package-authoring.js";
/**
 * Prebuilt Script & Skill Catalogue (spec §12).
 *
 * These ship with Naelao as platform-level scripts, available to all agents. A prebuilt
 * script contributes a set of named OPERATIONS that the agent invokes via
 * script.run(opName, params). Operations are bundled platform code (not stored per-agent
 * in R2) — the agent's distilled scripts compose them.
 *
 * Catalogue: r2-workspace, web-search, file-manager, knowledge-base, notifications,
 *   sub-agent, dynamic-workflow, mcp-connector,
 *   browser-use (Tier 4), code-exec (Tier 2/5), memory (episodic/semantic Memory OS).
 * Deferred: vision-delegate (Workers AI vision model wiring — needs a multimodal model
 * binding decision, tracked separately from the Tier 2-5 execution substrate).
 */

import type { ScriptDomain, ExecutionTier, ScriptEngineEnv } from "../types.js";
import { r2Workspace } from "./r2-workspace.js";
import { fileManager } from "./file-manager.js";
import { webSearch } from "./web-search.js";
import { knowledgeBase } from "./knowledge-base.js";
import { artifacts } from "./artifacts.js";
import { generativeUi } from "./generative-ui.js";
import { image } from "./image.js";
import { approvals } from "./approvals.js";
import { notifications } from "./notifications.js";
import { subAgent } from "./sub-agent.js";
import { dynamicWorkflow } from "./dynamic-workflow.js";
import { mcpConnector } from "./mcp-connector.js";
import { browserUse } from "./browser-use.js";
import { computerUse } from "./computer-use.js";
import { codeExec } from "./code-exec.js";
import { memory } from "./memory.js";
import { fabric } from "./fabric.js";
import { wiki } from "./wiki.js";
import { projectJournal } from "./project-journal.js";
import { spaceBlackboard } from "./space-blackboard.js";
import { subspaceBlackboard } from "./subspace-blackboard.js";
import { spaceCoordination } from "./space-coordination.js";
import { conversation } from "./conversation.js";
import { lock } from "./lock.js";
import { projectTasks } from "./project-tasks.js";
import { projectShell } from "./project-shell.js";
import { projectApps } from "./project-apps.js";
import { extensionDraft } from "./extension-draft.js";
import { workspaceAdmin } from "./workspace-admin.js";
import { partner } from "./partner.js";
import { projectCoordination } from "./project-coordination.js";
import { skillManager } from "./skill-manager.js";
import { environments } from "./environments.js";
import { agent37 } from "./agent37.js";
import { localMachine } from "./local-machine.js";
import { workspace } from "./workspace.js";
import { schedule } from "./schedule.js";
import { tasks } from "./tasks.js";
import { plan } from "./plan.js";
import { goalPlanner } from "./goal-planner.js";
import { taskBlackboard } from "./task-blackboard.js";
import { executiveCabinet } from "./executive-cabinet.js";
import { modelRaceScript } from "./model-race-script.js";
import { runtimeDiscovery } from "./runtime-discovery.js";
import { languageDetection } from "./language-detection.js";
import { languageGlossary } from "./language-glossary.js";
import { languageTranslation } from "./language-translation.js";
import { browserDemonstrations } from "./browser-demonstrations.js";
import { assistantPhone } from "./assistant-phone.js";
import { assistantMail } from "./assistant-mail.js";
import { attachments } from "./attachments.js";
import { documentProcessing } from "./document-processing.js";

/** Context handed to every prebuilt operation. */
export interface PrebuiltOpContext {
  env: ScriptEngineEnv;
  commands?: ReadonlyMap<string, { operation: string; requiresTier: ExecutionTier; usage: string }>;
  authorizeShell?: (resource: { kind: "command" | "file"; name: string; access?: "read" | "write" }) => Promise<boolean>;
  /** Call another script (prebuilt op or stored) — enables skills calling skills (§7). */
  run: (name: string, params: Record<string, unknown>) => Promise<unknown>;
}

export type PrebuiltOp = (
  args: Record<string, unknown>,
  ctx: PrebuiltOpContext
) => Promise<unknown>;

export interface PrebuiltScript {
  name: string;
  description: string;
  /** Optional detailed operating instructions supplied by a prebuilt skill. */
  manual_markdown?: string;
  domain: ScriptDomain;
  requires_tier: ExecutionTier;
  /** Operation name → handler. Operation names are what the agent passes to script.run. */
  operations: Record<string, PrebuiltOp>;
  /**
   * Optional one-line parameter hint per operation name — what `script.run(name, params)` actually
   * needs for THAT operation, surfaced to the reasoner via `availableOperationsGrouped()`.
   *
   * Live-reported bug this exists to close: `available_operations` told the model an operation's
   * NAME and its owning script's one-line description, but never its parameter shape — so a model
   * asked to "create a thread in project p1" called `thread.create({})` with no `project_id` at
   * all (the op silently falls back to the run's own ambient project, which is absent for a
   * Space Assistant run — so the thread landed with no project attached), and never even attempted
   * `thread.send_message` because it had no idea what fields that call needed. Optional so this can
   * be populated incrementally, script by script — an operation with no entry here works exactly
   * as it did before, just without the extra hint. See `project-coordination.ts` for the first
   * populated example.
   */
  paramHints?: Record<string, string>;
  /** Host-provided JSON schemas for typed code discovery; hints remain valid when absent. */
  inputSchemas?: Record<string, Record<string, unknown>>;
}

/** The full catalogue shipped in this build, keyed by prebuilt script name. */
export const PREBUILT_SCRIPTS: Record<string, PrebuiltScript> = {
  [assistantMail.name]: assistantMail,
  [assistantPhone.name]: assistantPhone,
  [browserDemonstrations.name]: browserDemonstrations,
  [documentProcessing.name]: documentProcessing,
  [languageDetection.name]: languageDetection,
  [languageGlossary.name]: languageGlossary,
  [languageTranslation.name]: languageTranslation,
  [attachments.name]: attachments,
  [runtimeDiscovery.name]: runtimeDiscovery,
  [r2Workspace.name]: r2Workspace,
  [fileManager.name]: fileManager,
  [webSearch.name]: webSearch,
  [knowledgeBase.name]: knowledgeBase,
  [artifacts.name]: artifacts,
  [generativeUi.name]: generativeUi,
  [image.name]: image,
  [approvals.name]: approvals,
  [notifications.name]: notifications,
  [packageAuthoring.name]: packageAuthoring,
  [subAgent.name]: subAgent,
  [dynamicWorkflow.name]: dynamicWorkflow,
  // Connector layer: reach any external platform over MCP (Whop, Gumroad, Beehiiv, …).
  [mcpConnector.name]: mcpConnector,
  // Execution ladder Tiers 2/4/5: real browser + sandboxed code execution.
  [browserUse.name]: browserUse,
  [computerUse.name]: computerUse,
  [codeExec.name]: codeExec,
  // Memory OS: episodic log + semantic recall + user model (Hermes-pattern self-managed memory).
  [memory.name]: memory,
  // Memory OS Layer 4 (Fabric) + Layer 6 (LLM Wiki) — cross-session consolidation + curated vault.
  [fabric.name]: fabric,
  [wiki.name]: wiki,
  // The project's shared state file — what the goal is, what is done, what is left. Read on
  // demand (never injected per call) so an assistant can answer "where is this project at"
  // without walking every thread in it.
  [projectJournal.name]: projectJournal,
  [spaceBlackboard.name]: spaceBlackboard,
  [subspaceBlackboard.name]: subspaceBlackboard,
  [spaceCoordination.name]: spaceCoordination,
  // Search the full uncompacted transcript — the other half of conversation compaction, so a
  // model that is missing detail can look it up instead of answering from a partial record.
  [conversation.name]: conversation,
  // Generic named-lock primitive — the building block for script-composed concurrency
  // strategies (e.g. CSV row locking), not a bespoke locking mechanism per use case.
  [lock.name]: lock,
  [projectTasks.name]: projectTasks,
  [projectShell.name]: projectShell,
  [projectApps.name]: projectApps,
  [extensionDraft.name]: extensionDraft,
  // Workspace scaffolding (§A1.17 Phase G) — lets the Launchpad business-builder assistant
  // actually create/configure projects and read the agent roster, not just describe them.
  [workspaceAdmin.name]: workspaceAdmin,
  [partner.name]: partner,
  // Assistant<->project-agent consult lane + on-demand thread read (§A1.18 thread model) — a
  // private subthread, not a shared transcript with the visible user<->agent thread. See its
  // own header for why this is a separate script from workspace-admin (general, not Launchpad-
  // specific business scaffolding).
  [projectCoordination.name]: projectCoordination,
  // The agent's own skill library: what is working, what is broken and why, and what to do
  // about it (skill-health.ts derives the verdict; this is where the agent acts on it).
  [skillManager.name]: skillManager,
  // Local-machine-as-container (§A1.17 Phase M) — grant-checked read/write/exec on a builder's
  // own machine via the Naelao Local Agent tunnel. No default access; see local-machine.ts.
  [localMachine.name]: localMachine,
  [environments.name]: environments,
  [agent37.name]: agent37,
  // Explicit R2 <-> container copy/move/list (§A1.17 Phase R) — replaces the old implicit
  // full-sync-every-/exec-call behavior; see workspace.ts.
  [workspace.name]: workspace,
  [schedule.name]: schedule,
  // A per-project task DAG (AVOS plan step 4) — distinct from project_journal's own loose
  // todos; see tasks.ts's own header for why this exists as a separate script.
  [tasks.name]: tasks,
  // The run-scoped plan/checklist (Claude Code TodoWrite). Enforced by loop.ts: once set, a run
  // can't stop with open steps. Distinct from `tasks` (durable, cross-agent) — see plan.ts.
  [plan.name]: plan,
  [goalPlanner.name]: goalPlanner,
  [taskBlackboard.name]: taskBlackboard,
  [executiveCabinet.name]: executiveCabinet,
  [modelRaceScript.name]: modelRaceScript,
};

/**
 * Build a flat operation map (opName → {handler, prebuilt}) for an agent's enabled
 * prebuilt list (scripts.json `prebuilt`). Unknown prebuilt names are ignored.
 */
export function buildOperationMap(
  enabled: string[]
): Map<string, { op: PrebuiltOp; prebuilt: PrebuiltScript }> {
  const map = new Map<string, { op: PrebuiltOp; prebuilt: PrebuiltScript }>();
  for (const name of enabled) {
    const prebuilt = PREBUILT_SCRIPTS[name];
    if (!prebuilt) continue;
    for (const [opName, op] of Object.entries(prebuilt.operations)) {
      map.set(opName, { op, prebuilt });
      // Older MCP scripts exported bare names. Keep them callable while exposing
      // stable namespaced methods for composition and typed discovery.
      if (name === "mcp-connector" && !opName.includes(".")) map.set(`mcp.${opName}`, { op, prebuilt });
    }
  }
  return map;
}

export {
  r2Workspace,
  fileManager,
  webSearch,
  knowledgeBase,
  artifacts,
  generativeUi,
  image,
  approvals,
  notifications,
  subAgent,
  dynamicWorkflow,
  browserUse,
  codeExec,
  memory,
  fabric,
  wiki,
  projectJournal,
  subspaceBlackboard,
  conversation,
  lock,
  projectTasks,
  projectShell,
  projectApps,
  extensionDraft,
  workspaceAdmin,
  partner,
  projectCoordination,
  modelRaceScript,
  localMachine,
  schedule,
  tasks,
  plan,
};
