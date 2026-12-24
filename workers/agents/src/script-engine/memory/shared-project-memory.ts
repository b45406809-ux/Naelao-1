/**
 * P24.09d: what a shared Project's bot remembers belongs to the Project, keyed by the Project's own id. The bot's
 * memory and the asker's personal facts are never read or written from a shared run.
 */
import type { MemoryStore } from "../types.js";

export function sharedProjectMemory(project: MemoryStore): MemoryStore {
  return {
    ...project,
    // A Project's notes are few and every member's chat shares them, so each question also gets the latest ones:
    // matching words alone misses a note phrased differently from the question.
    recall: async (query) => {
      const [matched, latest] = await Promise.all([project.recall(query), project.recall({ ...query, text: "", limit: 8 })]);
      return [...matched, ...latest.filter((fact) => !matched.some((other) => other.id === fact.id))];
    },
    // The shared store keeps facts only, so a plain note becomes one, named by its own first words.
    remember: async (entry) => {
      const saved = await project.remember(entry.entity && entry.relation && entry.attribute ? entry
        : { ...entry, entity: entry.text.trim().slice(0, 80), relation: "note", attribute: entry.text.trim().slice(0, 1000) });
      // An empty id is a refused write; the bot must not tell the chat it was saved.
      if (!saved.id) throw new Error("project_memory_not_saved");
      return saved;
    },
    // Members add to the Project's memory through the bot; only the Project's owner removes from it.
    forget: async () => {},
  };
}
