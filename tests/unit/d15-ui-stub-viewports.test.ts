import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

// D15.8 item 11 / D15.M6.3 / Ruling R-D15-3: canvas viewports without an implementation are not offered.
// The domain stubs (fixed sample data, no backend) must not be exported, and the canvas switcher lists only
// implemented views.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DOMAIN = readFileSync(join(ROOT, "apps/shell/src/components/viewports/DomainCanvases.tsx"), "utf8");
const CONTAINER = readFileSync(join(ROOT, "apps/shell/src/components/CanvasContainer.tsx"), "utf8");

const STUB_EXPORTS = ["VoiceAgentCanvas", "CustomerBotCanvas", "ModelStudioCanvas", "GrowthEngineCanvas", "AppStudioCanvas"];

describe("D15-11 stub viewports are hidden", () => {
  it("DomainCanvases exports no placeholder canvas", () => {
    for (const name of STUB_EXPORTS) {
      expect(DOMAIN, name).not.toMatch(new RegExp(`export (function|const) ${name}\\b`));
    }
  });

  it("the canvas switcher offers only implemented views", () => {
    const labels = [...CONTAINER.matchAll(/label: "([^"]+)"/g)].map((m) => m[1]);
    const pushed = [...CONTAINER.matchAll(/views\.push\(([\s\S]*?)\);/g)].map((m) => m[1]);
    const offered = [`Deliverable`, `Code Canvas`, `Extension Canvas`, `Micro-App`, `Terminal`, `GUI Display`];
    for (const label of labels) {
      expect(offered.some((o) => label.includes(o)), label).toBe(true);
    }
    expect(pushed.length).toBeGreaterThan(0);
    expect(CONTAINER).not.toMatch(/Voice Agent|Customer Bot|Model Studio|Growth Engine|App Studio/);
  });
});
