import { describe, it, expect } from "vitest";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { readdirSync, readFileSync, statSync } from "node:fs";

// D03.W7 / D03.M4.1 copy lint: no user-visible "project" copy in the shell. The bot page must say "bot" with no
// exceptions. Elsewhere the lint is a ratchet: the per-file counts below are the debt that exists today, and a
// file may not gain new user-visible "project" copy. Delete an entry when its file is cleaned up; the test then
// fails if the file regresses. Developer-mode copy (display-mode.ts developerOnly) is not yet excluded, so the
// baseline covers it too.
//
// Scan rules: JSX text nodes, and quoted or template string literals that contain a space and the word
// "project" (after removing ${...} interpolations, so identifiers like project.name do not count). Import and
// comment lines are skipped.

const SHELL_SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps/shell/src");
const BOT_PAGE = "app/p/[slug]/(shell)/bots/page.tsx";

const BASELINE: Record<string, number> = {
  "components/discover/SpacesDiscover.tsx": 37,
  "app/p/[slug]/(shell)/projects/[projectId]/page.tsx": 33,
  "components/AssistantSidePanels.tsx": 25,
  "components/ManagedRuntimeProfilesPanel.tsx": 17,
  "components/ChannelConnect.tsx": 14,
  "components/SpaceCoordinationPanel.tsx": 8,
  "components/ConnectorAliases.tsx": 6,
  "components/WorkflowPlanComposer.tsx": 5,
  "components/ProjectDecisionReviewPanel.tsx": 5,
  "components/SpaceMemberOnboardingPanel.tsx": 4,
  "components/ProjectComputersPanel.tsx": 4,
  "components/ArchiveKeyRotationPanel.tsx": 3,
  "components/CanvasContainer.tsx": 3,
  "components/ProjectCoordinationProposalPanel.tsx": 3,
  "components/spaces/SpacesMap.tsx": 3,
  "components/ProjectCanvas.tsx": 2,
  "components/AssistantVoicePanel.tsx": 2,
  "components/ProjectMainRestartRecipesEditor.tsx": 2,
  "components/WhatsAppMemberAccessPanel.tsx": 2,
  "components/ExtensionAgentMaintenanceDelegation.tsx": 2,
  "components/ProjectPullRequestPanel.tsx": 2,
  "components/SpaceComputerPanel.tsx": 2,
  "components/viewports/MicroAppCanvas.tsx": 2,
  "components/workers/CreateWorker.tsx": 2,
  "app/p/[slug]/(shell)/spaces/[spaceId]/departments/[departmentId]/page.tsx": 2,
  "components/ComposerDock.tsx": 1,
  "components/AssistantDelegationCard.tsx": 1,
  "components/Chat.tsx": 1,
  "components/ProjectKindPanel.tsx": 1,
  "components/AppCard.tsx": 1,
  "components/ExtensionSettingsForm.tsx": 1,
  "app/p/[slug]/(shell)/projects/[projectId]/threads/[threadId]/page.tsx": 1,
  "app/p/[slug]/(shell)/projects/all/page.tsx": 1,
  "app/p/[slug]/(shell)/agents/[agentId]/page.tsx": 1,
  "app/p/[slug]/(shell)/workflows/page.tsx": 1,
  "app/p/[slug]/(shell)/knowledge/page.tsx": 1,
  "app/p/[slug]/(shell)/threads/[threadId]/page.tsx": 1,
  "app/p/[slug]/(shell)/dashboard/page.tsx": 1,
  "app/p/[slug]/accept-invitation/page.tsx": 1,
};

const WORD = /\bprojects?\b/i;
const JSX_TEXT = />([^<>{}]*)</g;
const STRING_LITERAL = /"[^"\n]*"|'[^'\n]*'|`[^`\n]*`/g;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (name.endsWith(".tsx") && !name.includes(".test.")) out.push(path);
  }
  return out;
}

function countUserVisibleProjectCopy(source: string): number {
  let count = 0;
  for (const line of source.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("import ") || trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) continue;
    for (const match of line.matchAll(JSX_TEXT)) if (WORD.test(match[1])) count += 1;
    for (const match of line.matchAll(STRING_LITERAL)) {
      const text = match[0].slice(1, -1).replace(/\$\{[^}]*\}/g, "");
      if (WORD.test(text) && text.trim().includes(" ")) count += 1;
    }
  }
  return count;
}

const counts = new Map<string, number>();
for (const file of walk(SHELL_SRC)) {
  const n = countUserVisibleProjectCopy(readFileSync(file, "utf8"));
  if (n > 0) counts.set(relative(SHELL_SRC, file).split("\\").join("/"), n);
}

describe("D03.W7 copy lint: 'project' is not user-visible copy", () => {
  it("the bot page has no user-visible 'project' copy", () => {
    expect(counts.get(BOT_PAGE) ?? 0).toBe(0);
  });

  it("no shell file gains user-visible 'project' copy beyond its recorded baseline", () => {
    const regressions: string[] = [];
    for (const [file, n] of counts) {
      const allowed = BASELINE[file] ?? 0;
      if (n > allowed) regressions.push(`${file}: ${n} > baseline ${allowed}`);
    }
    expect(regressions).toEqual([]);
  });

  it("the baseline has no stale entries", () => {
    const stale = Object.keys(BASELINE).filter((file) => (counts.get(file) ?? 0) < BASELINE[file]);
    expect(stale).toEqual([]);
  });
});
