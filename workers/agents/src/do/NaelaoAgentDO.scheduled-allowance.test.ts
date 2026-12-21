import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// D10.8.6 part 2 / D09.8.11 wiring guard. The AgentDO's run-time behaviour is covered by the
// scheduled-run-allowance and scheduled-job-allowance-handoff tests; this pins the call sites that
// carry the hold from the route to the run-end settlement, so a refactor cannot drop one silently.
const DO_SOURCE = readFileSync(join(__dirname, "NaelaoAgentDO.ts"), "utf8");
const INDEX_SOURCE = readFileSync(join(__dirname, "..", "index.ts"), "utf8");

function body(source: string, startMarker: string, length: number): string {
  const start = source.indexOf(startMarker);
  expect(start, `missing ${startMarker}`).toBeGreaterThanOrEqual(0);
  return source.slice(start, start + length);
}

describe("D10.8.6 part 2: the scheduled run's plan hold is adopted by the AgentDO and settled once", () => {
  it("the /script/run route adopts the hold through the wrapper", () => {
    expect(DO_SOURCE).toContain('return this.handleScriptRunWithAllowance(request);');
    const wrapper = body(DO_SOURCE, "private async handleScriptRunWithAllowance(", 1400);
    expect(wrapper).toContain("scheduledRunAllowanceHoldFromRequest(");
    expect(wrapper).toContain("this.handleScriptRun(request, undefined, hold)");
    expect(wrapper).toMatch(/finally \{[\s\S]*if \(!hold\.settled\) await this\.releaseLlmTokenReservation\(hold\.tenantId, hold\.runId\)/);
  });

  it("the run-end settlement receives the adopted hold", () => {
    expect(DO_SOURCE).toContain("...(scheduledAllowance ? { scheduledAllowance } : {}),");
  });

  it("settleRunBilling settles the hold with actual tokens for a non-person-metered run, or releases it", () => {
    const settle = body(DO_SOURCE, "    if (params.scheduledAllowance && !planMetered) {", 900);
    expect(settle).toContain("scheduledRunAllowanceSettlement({ tokensUsed, openRouterPayer: params.openRouterPayer }) === \"release\"");
    expect(settle).toContain("this.settleLlmTokenReservation(tenantId, runId, tokensUsed, notes, {");
    expect(settle).not.toMatch(/project_id|payer_id/);
  });

  it("the zero-usage and BYOK exits release the hold rather than leaving it held", () => {
    expect(DO_SOURCE).toMatch(/if \(llmQuotaReserved\) await this\.settleLlmTokenReservation\(tenantId, runId, 0, notes\);\n      if \(params\.scheduledAllowance\) await this\.releaseScheduledAllowance\(params\.scheduledAllowance\);/);
    expect(DO_SOURCE).toMatch(/byok-llm`, \.\.\.serviceAttribution,\n        \}\);\n      \}\n      \/\/ The owner's own key[^\n]*\n      if \(params\.scheduledAllowance\) await this\.releaseScheduledAllowance/);
  });

  it("no per-call plan reservation is made for an adopted hold: a scheduled wake is never person-metered", () => {
    expect(DO_SOURCE).toContain("if (planMetered && !(llmQuotaReserved && lastPlanReservationId)) {");
    const hold = body(DO_SOURCE, "private async handleScriptRunWithAllowance(", 1400);
    expect(hold).toContain("const planMetered = callerRole === \"product_end_user\" || BUILDER_CALLER_ROLES.has(callerRole ?? \"\");");
  });

  it("wakeAgentGoal forwards the consumer's allowance reservation id to the AgentDO", () => {
    expect(INDEX_SOURCE).toContain("...(params.allowanceReservationId ? { allowanceReservationId: params.allowanceReservationId } : {}),");
  });
});
