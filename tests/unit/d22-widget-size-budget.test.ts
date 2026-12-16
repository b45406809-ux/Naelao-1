import { describe, expect, it } from "vitest";
import { measureWidgetGzipBytes, WIDGET_GZ_BUDGET_BYTES } from "../../apps/widget/scripts/size-budget.mjs";

describe("D22.M5.1 widget size budget", () => {
  it("keeps the minified gzip bundle under the 10 KB own claim", async () => {
    const bytes = (await measureWidgetGzipBytes()) as number;
    expect(bytes).toBeGreaterThan(0);
    expect(bytes).toBeLessThanOrEqual(WIDGET_GZ_BUDGET_BYTES);
  }, 60_000);
});
