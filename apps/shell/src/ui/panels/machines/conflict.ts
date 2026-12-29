// Two bots changed the same file. This works out what the person's choice for each file means for the server.

import type { WorkerWorkspaceConflictPreview, WorkerWorkspaceConflictPreviewVersion, WorkerWorkspaceConflictResolutionChange } from "@/lib/api";

export type Pick = "target" | "worker" | "own" | "delete";
export interface Choice { pick: Pick; text: string }
export interface Versions { path: string; target: WorkerWorkspaceConflictPreviewVersion; worker: WorkerWorkspaceConflictPreviewVersion }

const usable = (version: WorkerWorkspaceConflictPreviewVersion) => version.hash === null || version.content !== null || version.copyAllowed === true;
/** The versions to choose from, or why nobody can choose now. */
export function readPreview(preview: WorkerWorkspaceConflictPreview, path: string, other: string | undefined): { versions: Versions[]; blocked: string | null } {
  const versions: Versions[] = [{ path: preview.path, target: preview.target, worker: preview.worker }, ...(preview.paired ? [preview.paired] : [])];
  const pairFound = !other || (preview.paired?.path === other && Boolean(preview.paired.target.hash || preview.paired.worker.hash));
  const blocked = preview.stale || preview.path !== path ? "These files changed again since. Ask the bot to try once more."
    : !pairFound || versions.length !== (other ? 2 : 1) ? "The other file was not found."
      : versions.every((item) => usable(item.target) && usable(item.worker)) ? null : "One of these files is too big or cannot be read, so it cannot be settled here.";
  return { versions, blocked };
}
export const mayPick = (item: Versions, side: "target" | "worker") => item[side].hash !== null && (item[side].content !== null || item[side].copyAllowed === true);

export function changeFor(item: Versions, choice: Choice): WorkerWorkspaceConflictResolutionChange {
  const base = { path: item.path, expectedTargetHash: item.target.hash, expectedSourceHash: item.worker.hash };
  if (choice.pick === "delete") return { ...base, content: null };
  if (choice.pick === "own") return { ...base, content: choice.text };
  // Files without text are copied on the server; their contents never come here.
  const content = item[choice.pick].content;
  return content !== null ? { ...base, content } : { ...base, content: null, copyFrom: choice.pick };
}
/** Every file has a choice, and of two clashing names exactly one goes. */
export function settled(versions: readonly Versions[], choices: Readonly<Record<string, Choice | undefined>>): WorkerWorkspaceConflictResolutionChange[] | null {
  const changes = versions.flatMap((item) => { const choice = choices[item.path]; return choice ? [changeFor(item, choice)] : []; });
  if (changes.length !== versions.length) return null;
  return versions.length < 2 || changes.filter((change) => change.content === null && !change.copyFrom).length === 1 ? changes : null;
}

export interface DiffLine { kind: "same" | "gone" | "new" | "skip"; text: string }
/** Lines taken out and put in, with three unchanged lines around each change. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before === "" ? [] : before.split("\n"), b = after === "" ? [] : after.split("\n");
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const midA = a.slice(start, endA), midB = b.slice(start, endB);
  const lines: DiffLine[] = a.slice(0, start).map((text) => ({ kind: "same", text }));
  if (midA.length * midB.length > 1_000_000) lines.push(...midA.map((text): DiffLine => ({ kind: "gone", text })), ...midB.map((text): DiffLine => ({ kind: "new", text })));
  else {
    const width = midB.length + 1, best = new Uint32Array((midA.length + 1) * width);
    for (let i = midA.length - 1; i >= 0; i--) for (let j = midB.length - 1; j >= 0; j--) best[i * width + j] = midA[i] === midB[j] ? best[(i + 1) * width + j + 1]! + 1 : Math.max(best[(i + 1) * width + j]!, best[i * width + j + 1]!);
    let i = 0, j = 0;
    while (i < midA.length || j < midB.length) {
      if (i < midA.length && j < midB.length && midA[i] === midB[j]) { lines.push({ kind: "same", text: midA[i]! }); i++; j++; }
      else if (i < midA.length && (j >= midB.length || best[(i + 1) * width + j]! >= best[i * width + j + 1]!)) lines.push({ kind: "gone", text: midA[i++]! });
      else lines.push({ kind: "new", text: midB[j++]! });
    }
  }
  lines.push(...a.slice(endA).map((text): DiffLine => ({ kind: "same", text })));
  const near = lines.map((_, index) => lines.slice(Math.max(0, index - 3), index + 4).some((line) => line.kind !== "same"));
  return lines.flatMap((line, index): DiffLine[] => near[index] ? [line] : index === 0 || near[index - 1] ? [{ kind: "skip", text: "" }] : []);
}

const WHY: Record<string, string> = { delete_edit_or_path_collision: "One side deleted or renamed it, the other changed it", rename_edit_candidate: "It looks renamed on one side and changed on the other" };
export const whyConflict = (reason: string) => WHY[reason] ?? "Both changed it";
