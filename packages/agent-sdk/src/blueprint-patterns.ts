// A Project a template adds later, once per thing it manages, such as one per client (master spec Part 33, 33.15).
import type { BlueprintProject } from "./types.js";

export interface BlueprintEventTrigger {
  /** Only events the host writes; a template cannot listen to what a run can forge. */
  event: "partner.client_problem";
  /** The Space owner is told, on this channel. A template cannot name another recipient or run anything else. */
  notify: "email" | "web_push";
}

export interface BlueprintProjectPattern {
  id: string;
  project: Pick<BlueprintProject, "name" | "kind" | "templateMode" | "viewports" | "systemPrompt" | "initialTasks" | "starterFiles">;
  eventTriggers?: BlueprintEventTrigger[];
}

const PATTERN_ID = /^[a-z][a-z0-9_-]{1,47}$/;

export function validateBlueprintProjectPatterns(input: unknown): BlueprintProjectPattern[] {
  const invalid = () => new Error("blueprint_project_patterns_invalid");
  if (!Array.isArray(input) || input.length > 5) throw invalid();
  const seen = new Set<string>();
  return input.map((raw: BlueprintProjectPattern) => {
    const project = raw?.project;
    if (!raw || Object.keys(raw).some(key => !["id", "project", "eventTriggers"].includes(key)) || !PATTERN_ID.test(raw.id) || seen.has(raw.id)
      || !project || typeof project.name !== "string" || !project.name.trim() || typeof project.systemPrompt !== "string"
      || !Array.isArray(project.initialTasks) || !Array.isArray(project.starterFiles) || !project.viewports) throw invalid();
    seen.add(raw.id);
    const triggers = raw.eventTriggers ?? [];
    if (!Array.isArray(triggers) || triggers.length > 2 || triggers.some(trigger => !trigger || Object.keys(trigger).some(key => key !== "event" && key !== "notify")
      || trigger.event !== "partner.client_problem" || (trigger.notify !== "email" && trigger.notify !== "web_push"))) throw invalid();
    return structuredClone(raw);
  });
}
