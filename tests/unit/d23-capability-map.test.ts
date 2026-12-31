import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

// D23-04 / D23.M1.2: every How-it-works step carries data-capability, and each id exists in the
// capability register. Master spec D23.M1.2: the capability is verified live, or the step is marked coming.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const html = readFileSync(join(ROOT, "sites/naelao-com/index.html"), "utf8");
const register = JSON.parse(readFileSync(join(ROOT, "docs/quality/capabilities.json"), "utf8")) as {
  capabilities: Array<{ id: string; naelao_status: string }>;
};
const byId = new Map(register.capabilities.map((c) => [c.id, c]));

const howSection = /<section id="how">([\s\S]*?)<\/section>/.exec(html)?.[1] ?? "";
const steps = [...howSection.matchAll(/<div class="step"([^>]*)>/g)].map((m) => m[1]);

// Register statuses are free text; only "verified live" / "verified staging-live" count as live
// ("unverified live" and "partial (container live, ...)" do not).
const isLive = (status: string) => /^verified (staging-)?live\b/i.test(status);

/** Ids of How-it-works steps that claim a capability which is not live without saying "coming". */
function dishonestSteps(page: string): string[] {
  const how = /<section id="how">([\s\S]*?)<\/section>/.exec(page)?.[1] ?? "";
  return how.split('<div class="step"').slice(1).flatMap((step) => {
    const id = /data-capability="([^"]+)"/.exec(step)?.[1] ?? "(none)";
    const live = isLive(byId.get(id)?.naelao_status ?? "");
    return live || /<span class="soon">\s*coming\s*<\/span>/i.test(step) ? [] : [id];
  });
}

describe("D23-04 capability mapping", () => {
  it("every How-it-works step is backed by a live capability or marked coming", () => {
    expect(dishonestSteps(html)).toEqual([]);
  });

  it("flags a step for a non-live capability once its coming mark is removed", () => {
    const stripped = html.replace(/<span class="soon">COMING<\/span>/g, "");
    expect(dishonestSteps(stripped)).toContain("C-54");
  });

  it("treats only verified live statuses as live", () => {
    expect(isLive("verified staging-live")).toBe(true);
    expect(isLive("verified live (platform path); BYOK mock only")).toBe(true);
    for (const status of ["unverified live", "partial (container live, runtime UX unverified)", "present-unverified"]) {
      expect(isLive(status)).toBe(false);
    }
  });

  it("every How-it-works step has a data-capability attribute", () => {
    expect(steps.length).toBeGreaterThanOrEqual(5);
    for (const attrs of steps) expect(attrs).toMatch(/data-capability="C-\d{2}"/);
  });

  it("every data-capability id exists in the register", () => {
    const ids = [...howSection.matchAll(/data-capability="([^"]+)"/g)].map((m) => m[1]);
    const unknown = ids.filter((id) => !byId.has(id));
    expect(unknown).toEqual([]);
  });
});
