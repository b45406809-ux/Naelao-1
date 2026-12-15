/** Discover → Workflows "Fits your <bot> area": the first bot whose own name or description names
 *  one of the areas a template was written for. A reason only when there is a real match. */
export interface FitBot { id: string; name: string; description?: string | null }

export function fitBotFor<T extends FitBot>(roles: ReadonlyArray<string>, bots: ReadonlyArray<T>): { bot: T; role: string } | null {
  for (const bot of bots) {
    const text = `${bot.name} ${bot.description ?? ""}`.toLowerCase();
    for (const role of roles) {
      const word = role.trim().toLowerCase();
      if (!word) continue;
      if (new RegExp(`(^|[^a-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(text)) return { bot, role: word };
    }
  }
  return null;
}

/** "~10 credits a run (est.)" or "12 credits a run · from 3 runs here". */
export function creditLabel(credits: { per_run: number | null; measured: boolean; runs_measured: number }, ceiling: number): string {
  if (credits.per_run === null) return ceiling > 0 ? `Up to ${ceiling} credits a run` : "Credits not estimated";
  if (credits.measured) return `${credits.per_run} credits a run · from ${credits.runs_measured} run${credits.runs_measured === 1 ? "" : "s"} here`;
  return `~${credits.per_run} credits a run (est.)${ceiling > 0 ? ` · cap ${ceiling}` : ""}`;
}
