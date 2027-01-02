// When the bot's own cloud desktop may be used without asking again. Looking is read-only. Of the inputs, the first
// one in a task asks; after that only what the page's structure shows to be harmless goes ahead unasked, so typing,
// submitting, signing in, paying, deleting and anything that cannot be told apart still ask.
import type { ScriptEngineEnv } from "./types.js";

/** Stand-in names the approval plan trusts. Asking first about the real operation removes its stand-in. */
export const DESKTOP_LOOK = "environment.screen:cloud-desktop";
export const DESKTOP_INPUT = "environment.screen_input:cloud-desktop-safe";

const onDesktop = (params: Record<string, unknown>) => params.machine_id === "cloud-desktop";
export const isDesktopInput = (name: string, params: Record<string, unknown>) => name === "environment.screen_input" && onDesktop(params);

/** The input as the desktop takes it. */
export function desktopInput(params: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(["type", "x", "y", "text", "key", "direction"].filter(name => params[name] !== undefined)
    .map(name => [name, (name === "x" || name === "y") ? Number(params[name]) : params[name]]));
}

export async function desktopUnasked(env: ScriptEngineEnv, name: string, params: Record<string, unknown>,
  policy: { mode: "gate_listed" | "gate_unless_listed"; gated: ReadonlySet<string>; alwaysGated: ReadonlySet<string> }, actedBefore: boolean): Promise<boolean> {
  const look = name === "environment.screen";
  if (!look && name !== "environment.screen_input" || !onDesktop(params) || policy.alwaysGated.has(name) || env.groupGuestOwnerApprovalRequired === true) return false;
  const allowed = policy.mode === "gate_unless_listed" ? policy.gated.has(look ? DESKTOP_LOOK : DESKTOP_INPUT) : !policy.gated.has(name);
  if (!allowed) return false;
  // Turning it on costs money, so the first look at a desktop that is off is not free.
  if (look) return await env.cloudDesktopOpen?.().catch(() => false) ?? false;
  return actedBefore && (await env.cloudDesktopSafe?.(desktopInput(params)).catch(() => false) ?? false);
}
