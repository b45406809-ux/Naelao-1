// Plain words and checks for what an add-on of one bot may use and spend. No React here.
import { dateLocale } from "@/lib/i18n/translator";
import type { ProjectExtensionCapStatus, ProjectExtensionResourceGrantSnapshot, ProjectExtensionResourceUsageSnapshot, RuntimeCatalogueEntry } from "@/lib/api";
import { projectExtensionCapStatusLabel, projectExtensionSetupStatusLabel, type ProjectExtensionResourceRequirement } from "@/lib/api";
import { extensionResourceCostDisclosure, previewExtensionResourceRequirements } from "@/lib/extension-resource-preview";
import { niceName } from "./addons";

export type Wanted = ProjectExtensionResourceGrantSnapshot["requirements"][number];

const STATE = { enabled: "On", "resource approval required": "Waiting for your OK", "setup incomplete": "Setup didn't finish", paused: "Paused" } as const;
export const setupWords = (status: string, requirements: ProjectExtensionResourceRequirement[] | undefined): string => STATE[projectExtensionSetupStatusLabel(status, requirements)];

const lower = (text: string) => text.toLowerCase();
export const wantedTitle = (item: Pick<Wanted, "kind" | "gadget_id">): string => ({
  structured_data: item.gadget_id ? `Use the data in ${niceName(item.gadget_id)}` : "Use its data", objects: "Keep files", jobs: "Run workflows", knowledge: "Look things up in Knowledge",
})[item.kind];
/** What it may touch: tables, workflows or Knowledge collections. */
export const wantedTargets = (item: Pick<Wanted, "requested_tables" | "requested_workflows" | "requested_publications">): string[] =>
  [...item.requested_tables, ...item.requested_workflows, ...item.requested_publications ?? []].map((id) => lower(niceName(id)));
export const operationWord = (id: string): string => niceName(id.replace(/\./g, " "));

const size = (bytes: number) => bytes >= 1_048_576 ? `${Math.round(bytes / 104_857.6) / 10} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
/** The hard limits the maker signed, for one request. */
export function limitLine(requirements: unknown, id: string): string | null {
  const found = previewExtensionResourceRequirements(requirements).requirements.find((item) => item.id === id);
  return found ? `At most ${found.limits.requestsPerMinute} times a minute, ${size(found.limits.maxBytesPerOperation)} each time.` : null;
}
export const costWords = (): string | null => extensionResourceCostDisclosure().status === "unknown" ? "There is no fixed price for what it stores or moves. Runs count against the limits below." : null;

const MOST = 10_000_000;
/** One credit is one US cent; the server refuses anything else too. */
export function readBudget(run: string, month: string): { run: number; month: number } | { problem: string } {
  const a = Number(run), b = Number(month);
  if (![a, b].every((value) => Number.isSafeInteger(value) && value >= 1 && value <= MOST)) return { problem: "Use whole numbers of credits, 1 or more." };
  return a > b ? { problem: "The limit for a month can't be lower than for one run." } : { run: a, month: b };
}
export const dollars = (credits: number): string => `$${(credits / 100).toFixed(2)}`;

const CAP: Record<string, { text: string; tone?: "warn" | "bad" }> = {
  [projectExtensionCapStatusLabel("ok")]: { text: "Within the limit" }, [projectExtensionCapStatusLabel("warning")]: { text: "Most of this month's limit is used", tone: "warn" },
  [projectExtensionCapStatusLabel("reached")]: { text: "The limit for this month is reached. It does nothing new until next month, or until you raise it.", tone: "bad" },
};
export const capWords = (status: ProjectExtensionCapStatus): { text: string; tone?: "warn" | "bad" } => CAP[projectExtensionCapStatusLabel(status)] ?? { text: "No limit is set yet" };
export function spent(usage: Pick<ProjectExtensionResourceUsageSnapshot, "credit_usage">): { line: string; percent: number | null } {
  const { settled_credits: used, held_credits: held, monthly_cap: cap } = usage.credit_usage;
  return { line: `${used.toLocaleString(dateLocale())}${cap === null ? "" : ` of ${cap.toLocaleString(dateLocale())}`} credits used this month${held ? `, ${held.toLocaleString(dateLocale())} set aside for runs under way` : ""}`, percent: cap ? (used + held) / cap * 100 : null };
}

export interface RuntimeChoice { id: string; name: string; about: string; size: string; state: "ready" | "added" | "plan" | "unknown" }
/** Computers that can be added here. Ones that are not set up on this server are left out. */
export function runtimeChoices(images: RuntimeCatalogueEntry[], added: ReadonlySet<string>): RuntimeChoice[] {
  return images.filter((image) => image.available).map((image) => {
    const box = image.install_manifest?.containers?.[0]?.resources;
    return { id: image.id, name: image.name, about: image.description, size: box ? `${box.cpuCores} CPU, ${box.memoryMb >= 1024 ? `${Math.round(box.memoryMb / 102.4) / 10} GB` : `${box.memoryMb} MB`} memory` : "",
      state: image.install_manifest?.id && added.has(image.install_manifest.id) ? "added" : image.plan_available === false ? "plan" : box ? "ready" : "unknown" };
  });
}
