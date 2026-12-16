import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

// D03.W5 / D03.M2.3: the chat surfaces of a paused bot show the paused banner (owner, group and customer wording).

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

describe("D03.W5 paused bot banner is wired into the project chat canvas", () => {
  it("ProjectCanvas derives the banner from bot_paused and the chat kind", () => {
    const canvas = read("apps/shell/src/components/ProjectCanvas.tsx");
    expect(canvas).toMatch(/pauseNotice\(\{ paused: Boolean\(project\.bot_paused\), kind: chatKind\(thread\), botName: project\.name \}\)/);
    const renders = canvas.match(/\{pauseText \? <p role="status" className="lp-bs-paused">\{pauseText\}<\/p> : null\}/g) ?? [];
    expect(renders.length).toBe(2);
  });
});
