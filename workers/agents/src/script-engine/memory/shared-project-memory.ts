/**
 * P24.09d: what a shared Project's bot remembers belongs to the Project, keyed by the Project's own id. The bot's
 * memory and the asker's personal facts are never read or written from a shared run.
 */
import type { MemoryStore } from "../types.js";

export function sharedProjectMemory(project: MemoryStore): MemoryStore {
  return {
    ...project,
    // The shared store keeps facts only, so a plain note becomes one, named by its own first words.
    remember: (entry) => project.remember(entry.entity && entry.relation && entry.attribute ? entry
      : { ...entry, entity: entry.text.trim().slice(0, 80), relation: "note", attribute: entry.text.trim().slice(0, 1000) }),
    // Members add to the Project's memory through the bot; only the Project's owner removes from it.
    forget: async () => {},
  };
}
