import { describe, it, expect } from "vitest";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

// D23-04 / D23.M1.2: every How-it-works step carries data-capability, and each id exists in the
// capability register. Status honesty (live vs not) is not gated here; see the queue record for the owner copy decision.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const html = readFileSync(join(ROOT, "sites/naelao-com/index.html"), "utf8");
const register = JSON.parse(readFileSync(join(ROOT, "docs/quality/capabilities.json"), "utf8")) as {
  capabilities: Array<{ id: string; naelao_status: string }>;
};
const byId = new Map(register.capabilities.map((c) => [c.id, c]));

const howSection = /<section id="how">([\s\S]*?)<\/section>/.exec(html)?.[1] ?? "";
const steps = [...howSection.matchAll(/<div class="step"([^>]*)>/g)].map((m) => m[1]);

describe("D23-04 capability mapping", () => {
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
