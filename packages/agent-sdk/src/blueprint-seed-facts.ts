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
