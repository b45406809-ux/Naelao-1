// What a template carries about workflows and connected apps (master spec Part 33, P33.03). A template names the
// apps a customer must connect; it never holds an account, a login, a token or a connection id.
import type { BlueprintProject, BlueprintScheduledJob } from "./types.js";

export interface BlueprintRequiredApp {
  /** The app's catalogue key, for example "gmail". */
  app: string;
  access: "read" | "write";
  /** Shown to the customer before they connect. */
  purpose: string;
  required: boolean;
}

const APP_KEY = /^[a-z][a-z0-9_-]{1,39}$/;
const FIELDS = new Set(["app", "access", "purpose", "required"]);

/** Strict: an unknown field is refused, so nothing like a token or an account id can ride along. */
export function validateBlueprintRequiredApps(input: unknown): BlueprintRequiredApp[] {
  if (!Array.isArray(input) || input.length > 20) throw new Error("blueprint_required_apps_invalid");
  const seen = new Set<string>();
  return input.map((raw: unknown) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(key => !FIELDS.has(key)))
      throw new Error("blueprint_required_apps_invalid");
    const { app, access, purpose, required } = raw as Record<string, unknown>;
    if (typeof app !== "string" || !APP_KEY.test(app) || seen.has(app) || (access !== "read" && access !== "write")
      || typeof purpose !== "string" || !purpose.trim() || purpose.length > 200 || typeof required !== "boolean")
      throw new Error("blueprint_required_apps_invalid");
    seen.add(app);
    return { app, access, purpose: purpose.trim(), required };
  });
}

export interface BlueprintWorkflowSource { projectId: string; name: string; cron: string; tz?: string | null; goal: string }

/** Adds the author's chosen workflows to their Projects. Only the name, time and instruction are copied: not what
 * the author approved, their spend limit, their script or their outbound settings. Activation creates them paused. */
export function attachBlueprintWorkflows<T extends { projects: BlueprintProject[] }>(blueprint: T, workflows: readonly BlueprintWorkflowSource[]): T {
  const next = structuredClone(blueprint);
  workflows.forEach((workflow, index) => {
    const project = next.projects.find(item => item.id === workflow.projectId);
    if (!project) throw new Error("blueprint_workflow_project_not_selected");
    const job: BlueprintScheduledJob = { id: `workflow-${index + 1}`, name: workflow.name, cron: workflow.cron,
      ...(workflow.tz ? { tz: workflow.tz } : {}), goal: workflow.goal };
    project.scheduledJobs = [...(project.scheduledJobs ?? []), job];
    if (project.scheduledJobs.length > 10) throw new Error("blueprint_workflow_limit");
  });
  return next;
}
