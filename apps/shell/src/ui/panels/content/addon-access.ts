// Plain words and checks for what an add-on of one bot may use and spend. No React here.
import { dateLocale } from "@/lib/i18n/translator";
import type { ProjectExtensionCapStatus, ProjectExtensionResourceGrantSnapshot, ProjectExtensionResourceUsageSnapshot, RuntimeCatalogueEntry } from "@/lib/api";
import { projectExtensionCapStatusLabel, projectExtensionSetupStatusLabel, type ProjectExtensionResourceRequirement } from "@/lib/api";
import { extensionResourceCostDisclosure, previewExtensionResourceRequirements } from "@/lib/extension-resource-preview";
import { niceName } from "./addons";
import { t } from "@/lib/i18n/screens/content";

export type Wanted = ProjectExtensionResourceGrantSnapshot["requirements"][number];

const STATE = { enabled: "content.on", "resource approval required": "content.state.waiting", "setup incomplete": "content.state.unfinished", paused: "content.paused" } as const;
export const setupWords = (status: string, requirements: ProjectExtensionResourceRequirement[] | undefined): string => t(STATE[projectExtensionSetupStatusLabel(status, requirements)]);

const lower = (text: string) => text.toLowerCase();
export const wantedTitle = (item: Pick<Wanted, "kind" | "gadget_id" | "shared_record">): string => ({
  structured_data: item.gadget_id ? t("content.wanted.dataIn", { name: niceName(item.gadget_id) }) : t("content.wanted.data"), objects: t("content.wanted.files"), jobs: t("content.wanted.workflows"), knowledge: t("content.wanted.knowledge"),
  shared_records: item.shared_record ? t("content.wanted.dataIn", { name: niceName(item.shared_record.from) }) : t("content.wanted.data"),
})[item.kind];
/** What it may touch: tables, workflows or Knowledge collections. */
export const wantedTargets = (item: Pick<Wanted, "requested_tables" | "requested_workflows" | "requested_publications" | "shared_record">): string[] =>
  [...item.requested_tables, ...item.requested_workflows, ...item.requested_publications ?? [],
    ...(item.shared_record ? [item.shared_record.type_id, ...item.shared_record.fields] : [])].map((id) => lower(niceName(id)));
export const operationWord = (id: string): string => niceName(id.replace(/\./g, " "));

const size = (bytes: number) => bytes >= 1_048_576 ? `${Math.round(bytes / 104_857.6) / 10} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
/** The hard limits the maker signed, for one request. */
export function limitLine(requirements: unknown, id: string): string | null {
  const found = previewExtensionResourceRequirements(requirements).requirements.find((item) => item.id === id);
  return found ? t("content.limit.line", { count: found.limits.requestsPerMinute, size: size(found.limits.maxBytesPerOperation) }) : null;
}
export const costWords = (): string | null => extensionResourceCostDisclosure().status === "unknown" ? t("content.cost.noPrice") : null;

const MOST = 10_000_000;
/** One credit is one US cent; the server refuses anything else too. */
export function readBudget(run: string, month: string): { run: number; month: number } | { problem: string } {
  const a = Number(run), b = Number(month);
  if (![a, b].every((value) => Number.isSafeInteger(value) && value >= 1 && value <= MOST)) return { problem: t("content.budget.whole") };
  return a > b ? { problem: t("content.budget.order") } : { run: a, month: b };
}
export const dollars = (credits: number): string => `$${(credits / 100).toFixed(2)}`;

export const capWords = (status: ProjectExtensionCapStatus): { text: string; tone?: "warn" | "bad" } => {
  const label = projectExtensionCapStatusLabel(status);
  if (label === projectExtensionCapStatusLabel("ok")) return { text: t("content.cap.ok") };
  if (label === projectExtensionCapStatusLabel("warning")) return { text: t("content.cap.warning"), tone: "warn" };
  if (label === projectExtensionCapStatusLabel("reached")) return { text: t("content.cap.reached"), tone: "bad" };
  return { text: t("content.cap.none") };
};
export function spent(usage: Pick<ProjectExtensionResourceUsageSnapshot, "credit_usage">): { line: string; percent: number | null } {
  const { settled_credits: used, held_credits: held, monthly_cap: cap } = usage.credit_usage;
  const values = { used: used.toLocaleString(dateLocale()), cap: cap === null ? "" : cap.toLocaleString(dateLocale()), held: held.toLocaleString(dateLocale()) };
  const key = cap === null ? held ? "content.spent.held" : "content.spent" : held ? "content.spent.cappedHeld" : "content.spent.capped";
  return { line: t(key, values), percent: cap ? (used + held) / cap * 100 : null };
}

export interface RuntimeChoice { id: string; name: string; about: string; size: string; state: "ready" | "added" | "plan" | "unknown" }
/** Computers that can be added here. Ones that are not set up on this server are left out. */
export function runtimeChoices(images: RuntimeCatalogueEntry[], added: ReadonlySet<string>): RuntimeChoice[] {
  return images.filter((image) => image.available).map((image) => {
    const box = image.install_manifest?.containers?.[0]?.resources;
    return { id: image.id, name: image.name, about: image.description, size: box ? t("content.computer.size", { cpu: box.cpuCores, memory: box.memoryMb >= 1024 ? `${Math.round(box.memoryMb / 102.4) / 10} GB` : `${box.memoryMb} MB` }) : "",
      state: image.install_manifest?.id && added.has(image.install_manifest.id) ? "added" : image.plan_available === false ? "plan" : box ? "ready" : "unknown" };
  });
}
