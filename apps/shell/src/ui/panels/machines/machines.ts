// What the computer panels work out from server data, without any markup.

import { dateLocale } from "@/lib/i18n/translator";
import { ACCOUNTS_PER_PROFILE, SANDBOX_PROFILE_ORDER, type SandboxProfile } from "@naelao/billing-core";
import type { ExtensionSettingsSchema } from "@naelao/agent-sdk";
import { ApiError, type ContainerInstallation, type LiveBrowserSession, type LiveRunStep, type Message, type NamedMachineGrant, type NamedTunnel, type ProjectMainRuntimeProfile, type SidecarArtifactTransferReceipt } from "@/lib/api";
import type { AppSource } from "./AppFrame";
import { displayToolParams, mergeSteps } from "../../chat/steps";

/** A computer signs in every 15 s; after 45 s without one it is not connected (the rule the server uses). */
const ONLINE_MS = 45_000;
export const GRANT_DAYS = 90;

export type MachineState = "online" | "offline" | "disconnected";
export const machineState = (machine: Pick<NamedTunnel, "status" | "heartbeatAt">, now: number): MachineState =>
  machine.status === "revoked" ? "disconnected" : machine.heartbeatAt && now - machine.heartbeatAt < ONLINE_MS ? "online" : "offline";

/** Screen access belongs to the owner alone, and only where the computer was added with it. */
export function screenGrant(machine: Pick<NamedTunnel, "ownerId" | "grants">, me: string, botId?: string): NamedMachineGrant | undefined {
  return machine.ownerId === me ? machine.grants.find((grant) => grant.actorId === me && grant.screen && (!botId || !grant.projectId || grant.projectId === botId)) : undefined;
}
/** A disconnected computer loses its grants; it stays listed so it can be seen and removed. */
export const forBot = (machine: Pick<NamedTunnel, "grants"> & Partial<Pick<NamedTunnel, "status">>, botId?: string) => !botId || machine.status === "revoked" || machine.grants.some((grant) => !grant.projectId || grant.projectId === botId);

/** The server's own name rule, reached from whatever the person typed ("Office laptop" becomes office-laptop). */
export const machineName = (typed: string) => typed.trim().toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, 63).replace(/-+$/, "");
export function checkMachine(name: string, folder: string): string | null {
  if (machineName(name).length < 2) return "Give the computer a short name that starts with a letter.";
  const path = folder.trim();
  if (!/^(?:\/|[A-Za-z]:[\\/])/.test(path)) return "Type the full path of the folder, for example /Users/jo/Quotes.";
  return path === "/" || /^[A-Za-z]:[\\/]?$/.test(path) ? "Pick one folder, not the whole disk." : null;
}

const quoted = (value: string) => `"${value.replace(/["\\$`]/g, "\\$&")}"`;
export function connectCommand(apiUrl: string, ticket: { name: string }, folder: string, screen: boolean): string {
  const hub = apiUrl.replace(/\/v1\/?$/, "").replace(/\/$/, "");
  return `naelao-bridge login --url ${hub} --name ${ticket.name} --enrollment-file naelao-ticket.json --allow-dir ${quoted(folder)} --allow-sandboxed-shell${screen ? " --allow-control" : ""} && naelao-bridge connect --name ${ticket.name}`;
}

export function screenProblem(error: string | undefined): string {
  if (error === "local_machine_offline") return "The computer is not connected. Start the Naelao program on it.";
  if (error === "tunnel_machine_grant_denied") return "This computer was added without screen access.";
  if (error?.startsWith("bridge_screen_consent") || error?.startsWith("bridge_control_consent")) return "The program on the computer was started without screen access.";
  if (error?.startsWith("bridge_screen_tool_missing")) return `The computer is missing a tool it needs: ${error.slice("bridge_screen_tool_missing: ".length)}.`;
  return "The screen could not be read. It is tried again on its own.";
}
/** Where a click on the shown picture lands on the real screen. */
export function pointOnScreen(at: { x: number; y: number }, box: { left: number; top: number; width: number; height: number }, picture: { width: number; height: number }) {
  const place = (value: number, size: number, real: number) => Math.min(real - 1, Math.max(0, Math.round(value / size * real)));
  return { x: place(at.x - box.left, box.width, picture.width), y: place(at.y - box.top, box.height, picture.height) };
}

/** A browser a bot touched in the last ten minutes is still worth showing. */
const RECENT_MS = 10 * 60_000;
export const recentBrowsers = (sessions: readonly LiveBrowserSession[], now: number) =>
  sessions.filter((item) => item.expires_at > now && now - item.updated_at < RECENT_MS).sort((a, b) => b.updated_at - a.updated_at);
/** No browser service for this chat yet: ask once a minute instead of every few seconds. */
export const browserPollDelay = (outcome: "ok" | "unavailable" | "error") => outcome === "unavailable" ? 60_000 : 4_000;
export function hostOf(url: string): string { try { return new URL(url).host; } catch { return url; } }
export function browserProblem(error: unknown): string {
  const code = error instanceof ApiError ? error.errorCode ?? "" : "";
  if (code === "browser_session_closed" || code === "browser_session_not_found") return "This browser has closed.";
  if (code === "browser_live_view_requires_chromium") return "This bot reads pages without a picture, so there is nothing to watch.";
  if (code === "browser_grant_revoked") return "You no longer have access to this browser.";
  return "The live view did not open. Try again in a moment.";
}

export interface ComputerLimits { maxProfile: SandboxProfile; accounts: number; dedicated: number }
/** Bots that can work at once on a computer of this size under these plan limits. */
export const botsAtOnceLimit = (limits: ComputerLimits, profile: SandboxProfile) => Math.max(1, Math.min(limits.accounts, ACCOUNTS_PER_PROFILE[profile]));
/** Computer sizes the plan allows, smallest first. */
export const allowedProfiles = (limits: ComputerLimits): SandboxProfile[] => SANDBOX_PROFILE_ORDER.slice(0, SANDBOX_PROFILE_ORDER.indexOf(limits.maxProfile) + 1);
export const isProfile = (value: string | undefined): value is SandboxProfile => (SANDBOX_PROFILE_ORDER as readonly string[]).includes(value ?? "");
const SIZE: Record<string, string> = { lite: "Mini", "standard-1": "Small", "standard-2": "Medium", "standard-3": "Large", "standard-4": "Extra large" };
export const sizeName = (profile: string) => SIZE[profile] ?? profile;

type RuntimeState = NonNullable<ProjectMainRuntimeProfile["runtimeStatus"]>["state"];
const RUNTIME: Record<RuntimeState, string> = { registered: "Getting ready", active: "On", sleeping: "Asleep", recovery_required: "Needs a check", erased: "Erased", unknown: "Not known" };
export const runtimeLabel = (state: RuntimeState | undefined) => state ? RUNTIME[state] ?? RUNTIME.unknown : "Not started yet";

export const words = (value: string) => { const text = value.replace(/[_-]+/g, " ").trim(); return text.charAt(0).toUpperCase() + text.slice(1); };
export const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString(dateLocale())} ${count === 1 ? one : many}`;
export const when = (value: string | number | null | undefined) => {
  const date = value === null || value === undefined ? new Date(NaN) : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(dateLocale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};

export interface Command { key: string; command: string | undefined; output: string | undefined; failed: boolean; active: boolean }
/** Every command in a trail of steps, with its result folded in. */
export const commandsIn = (steps: LiveRunStep[], run: string, live = false): Command[] => mergeSteps(steps).filter(({ step }) => step.name === "Bash" && step.phase !== "gate")
  .map(({ step, active }) => ({ key: `${run}:${step.seq}`, command: displayToolParams(step.params) ?? undefined, output: step.ok === false ? step.detail ?? step.output : step.output, failed: step.ok === false, active: live && active }));

/** What the provider reported for this chat, or null when it reported nothing. */
export function reportedUsage(messages: readonly Pick<Message, "metadata" | "activity">[], live: readonly LiveRunStep[]): { input: number; output: number } | null {
  const rows: Array<{ input_tokens?: number; output_tokens?: number }> = [
    ...messages.flatMap<{ input_tokens?: number; output_tokens?: number }>((message) => message.metadata?.provider_usage ? [message.metadata.provider_usage] : (message.activity ?? []).filter((step) => step.usage_source === "provider")),
    ...live.filter((step) => step.usage_source === "provider"),
  ];
  return rows.length ? { input: rows.reduce((sum, row) => sum + (row.input_tokens ?? 0), 0), output: rows.reduce((sum, row) => sum + (row.output_tokens ?? 0), 0) } : null;
}

export interface AppChoice extends AppSource { label: string; settings?: ExtensionSettingsSchema | undefined }
/** The apps add-ons brought for one bot, each with what it was allowed to do. */
export function appChoices(installed: readonly ContainerInstallation[], botId: string): AppChoice[] {
  return installed.flatMap(({ instance, manifest }) => {
    const parts = manifest.bundle?.primitives;
    if (instance.status !== "active" || instance.project_id !== botId || !instance.instance_id || !parts) return [];
    const install = instance.instance_id, prefix = instance.instance_key && instance.instance_key !== "default" ? `${instance.instance_key}_` : "";
    const actionApps = parts.flatMap((part) => part.kind === "gadget" && part.businessActions?.length && part.id ? [prefix + part.id] : []);
    const capabilities = (manifest.capabilityRequirements ?? []).filter((item) => manifest.declaredPermissions?.includes(item));
    return parts.flatMap((part) => part.kind === "canvas" && part.id && /^[a-z][a-z0-9_-]{1,63}$/.test(prefix + part.id)
      ? [{ appId: prefix + part.id, oneBot: true, install: { id: install, canvasId: part.id, tables: part.gadgetReads ?? [] }, actionApps, capabilities, label: part.name ?? `${manifest.name ?? words(instance.extension_id)}: ${words(part.id)}`, settings: manifest.settingsSchema }] : []);
  });
}

export interface BotContainer { installId: string; name: string; containerId: string }
/** Programs that add-ons run for one bot, each once. */
export function containersOf(installed: readonly ContainerInstallation[], botId: string): BotContainer[] {
  return installed.flatMap(({ instance, manifest }) => {
    const installId = instance.instance_id;
    if (instance.status !== "active" || instance.project_id !== botId || !installId) return [];
    const ids = [...(manifest.bundle?.primitives ?? []).filter((part) => part.kind === "container"), ...(manifest.containers ?? [])].flatMap((part) => part.id ? [part.id] : []);
    return [...new Set(ids)].map((containerId) => ({ installId, containerId, name: manifest.name ?? manifest.id ?? "Add-on" }));
  });
}
export function transferState(move: Pick<SidecarArtifactTransferReceipt, "status" | "publicationStatus">): "review" | "pending" | "done" | "failed" {
  if (move.status === "conflicted" || move.publicationStatus === "conflicted") return "review";
  if (move.status === "dispatching" || move.status === "indeterminate" || move.publicationStatus === "pending") return "pending";
  return move.status === "failed" ? "failed" : "done";
}
export const pathsIn = (text: string) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
/** For a date-and-time field, in the person's own time. */
export function localTime(value: string | undefined): string {
  const date = new Date(value ?? NaN);
  return Number.isNaN(date.getTime()) ? "" : new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
export function retentionProblem(days: string, reason: string, until: string): string | null {
  const count = Number(days);
  if (!Number.isSafeInteger(count) || count < 7 || count > 3650) return "Choose a whole number of days from 7 to 3650.";
  if (reason.trim().length < 10 || reason.trim().length > 500) return "Say why in 10 to 500 letters.";
  return until && Number.isNaN(new Date(until).getTime()) ? "Choose a valid end date and time." : null;
}
export const isCode = (path: string) => /\.(?:[cm]?[jt]sx?|json|html?|s?css|less|py|rb|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|php|sh|bash|sql|ya?ml|toml|xml|vue|svelte|astro|lua|r|tf|graphql|proto|ini|cfg|conf)$|(?:^|\/)(?:Dockerfile|Makefile)$/i.test(path);
