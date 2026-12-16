import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// D10.8.4 T0 (source guard): the agent's billing settle requests never carry project_id or payer_id.
// The billing settle route takes both from the held reservation (see workers/billing
// d10-settle-attribution.test.ts), so the agent must not be the source of truth for them.
const WINDOW = 420;
const SETTLE_ROUTE = /reservations\/settle"/g;

function settleBodyWindows(source: string): string[] {
  return [...source.matchAll(SETTLE_ROUTE)].map((match) => source.slice(match.index ?? 0, (match.index ?? 0) + WINDOW));
}

describe("D10.8.4 agent settle requests stay free of attribution fields", () => {
  it("the guard recognises a settle body that carries project_id or payer_id", () => {
    const forged = 'fetch(new Request("http://billing-worker/internal/decisions/reservations/settle", { body: JSON.stringify({ reservation_id: r, project_id: p }) }))';
    expect(settleBodyWindows(forged).some((window) => /project_id|payer_id/.test(window))).toBe(true);
  });

  it("every settle call in NaelaoAgentDO.ts sends only the reservation, outcome and receipt fields", () => {
    const source = readFileSync(join(__dirname, "NaelaoAgentDO.ts"), "utf8");
    const windows = settleBodyWindows(source);
    expect(windows.length).toBeGreaterThanOrEqual(5);
    for (const window of windows) expect(window).not.toMatch(/project_id|payer_id/);
  });
});
