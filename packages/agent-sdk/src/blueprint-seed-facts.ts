import { scrubEgress } from "./avos-features.js";
import type { BlueprintProject } from "./types.js";

/** A template's starting facts, as they may be saved: at most 50, short, complete, and with secrets removed. */
export function blueprintSeedFacts(project: Pick<BlueprintProject, "seedFacts">): Array<{ entity: string; relation: string; attribute: string }> {
  if (!Array.isArray(project.seedFacts)) return [];
  return project.seedFacts.flatMap((fact) => {
    const [entity, relation, attribute] = [fact?.entity, fact?.relation, fact?.attribute]
      .map((part) => typeof part === "string" ? scrubEgress(part.trim()).value : "");
    return entity && relation && attribute && entity.length <= 200 && relation.length <= 200 && attribute.length <= 500
      ? [{ entity, relation, attribute }] : [];
  }).slice(0, 50);
}

/** An author states starting facts when exporting a template, listed by the Project they belong to. */
export function attachBlueprintSeedFacts<T extends { projects: BlueprintProject[] }>(blueprint: T, byProject: unknown): T {
  if (!byProject || typeof byProject !== "object" || Array.isArray(byProject)) throw new Error("blueprint_seed_facts_invalid");
  const stated = new Map(Object.entries(byProject as Record<string, unknown>));
  const projects = blueprint.projects.map((project) => {
    const key = project.id ?? project.name;
    const facts = stated.get(key);
    if (facts === undefined) return project;
    stated.delete(key);
    const kept = blueprintSeedFacts({ seedFacts: facts as NonNullable<BlueprintProject["seedFacts"]> });
    // Dropping a fact silently would publish a template that knows less than its author thinks.
    if (!Array.isArray(facts) || kept.length !== facts.length) throw new Error("blueprint_seed_facts_invalid");
    return { ...project, seedFacts: kept };
  });
  if (stated.size) throw new Error("blueprint_seed_facts_project_unknown");
  return { ...blueprint, projects };
}
