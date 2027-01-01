/**
 * Part 34: a Space with "Use my own OpenRouter key" on runs its bots' chat models on that key only.
 * When the key is missing, refused or used up, the run says so and never moves to Naelao's key.
 */

/** Space setting "Use my own OpenRouter key (BYOK)", stored in `productConfig.modelConfig`. */
export function spaceUsesOwnOpenRouterKey(configJson: string | null | undefined): boolean {
  try {
    return (JSON.parse(configJson || "{}") as { productConfig?: { modelConfig?: { useOwnOpenRouterKey?: unknown } } })
      .productConfig?.modelConfig?.useOwnOpenRouterKey === true;
  } catch { return false; }
}

/** Reads the setting. A failed read throws: guessing "off" would spend Naelao's key. */
export async function spaceRequiresOwnKey(db: D1Database | undefined, tenantId: string, spaceId: string): Promise<boolean> {
  if (!db?.prepare) return false;
  const row = await db.prepare("SELECT config_json FROM spaces WHERE id = ? AND tenant_id = ?").bind(spaceId, tenantId).first<{ config_json: string | null }>();
  return spaceUsesOwnOpenRouterKey(row?.config_json);
}

export const OWN_KEY_FAILURES = {
  own_openrouter_key_missing: "This Space uses its own OpenRouter key, and no key could be read. An owner or admin needs to add it again in Settings.",
  own_openrouter_key_rejected: "OpenRouter refused this Space's own key. An owner or admin needs to check it in Settings.",
  own_openrouter_key_out_of_credit: "This Space's own OpenRouter key is out of credit or over its limit. An owner or admin needs to add credit or change the key.",
} as const;

export type OwnKeyFailure = keyof typeof OWN_KEY_FAILURES;

/** Which of the above a provider reply means, or null when it is not about the key. */
export function ownKeyFailure(status: number, detail: string): OwnKeyFailure | null {
  if (status === 402 || (status === 403 && /limit|credit|fund|payment/i.test(detail))) return "own_openrouter_key_out_of_credit";
  return status === 401 ? "own_openrouter_key_rejected" : null;
}
