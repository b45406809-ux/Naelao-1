import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

// D15-10 (read side): the Files view of a bot shows the per-file revision timeline from the checked
// history route. Restore is not wired here (needs the restore record contract).

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

describe("D15-10 checkpoint timeline (shell read side)", () => {
  it("the history wrapper calls the space-scoped workspace history route with the file path", () => {
    const api = read("apps/shell/src/lib/api/businesses.ts");
    expect(api).toMatch(/\/v1\/spaces\/\$\{encodeURIComponent\(spaceId\)\}\/projects\/\$\{encodeURIComponent\(projectId\)\}\/workspace\/history\?/);
    expect(api).toMatch(/new URLSearchParams\(\{ path \}\)/);
  });

  it("the Files tab shows the versions of the open file and restores one only after asking", () => {
    const view = read("apps/shell/src/ui/panels/content/FileView.tsx");
    expect(view).toMatch(/timelineRows\(/);
    expect(view).toMatch(/historyIsPartial\(data\)/);
    expect(view).toMatch(/onClick=\{\(\) => confirm\(\{[\s\S]{0,400}restoreWorkspaceFile\(spaceId, botId, session/);
  });
});
