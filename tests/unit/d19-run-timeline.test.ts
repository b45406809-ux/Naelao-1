// D19.M1.2 run timeline (T1-1): a run's steps, model calls and tool calls become one timeline JSON
// that validates against its schema, and long runs page instead of returning every step at once.
import { describe, expect, it } from "vitest";
import {
  MAX_TIMELINE_PAGE,
  buildRunTimeline,
  validateRunTimeline,
  type TimelineStepInput,
} from "../../packages/analytics-schema/src/index.js";

const RUN = { runId: "run-1", tenantId: "tenant-a", spaceId: "space-a", status: "completed" as const, startedAt: "2026-12-16T10:00:00.000Z", completedAt: "2026-12-16T10:00:05.000Z" };

const STEPS: TimelineStepInput[] = [
  { kind: "model_call", name: "reason", startedAt: "2026-12-16T10:00:00.100Z", durationMs: 900, status: "ok", model: "z-ai/glm-5.3-flash", provider: "cheapest", tokensIn: 120, tokensOut: 40, costUsdMicro: 35, ttftMs: 310 },
  { kind: "tool_call", name: "calendar.list", startedAt: "2026-12-16T10:00:01.100Z", durationMs: 200, status: "error", errorCode: "tool_failed" },
  { kind: "model_call", name: "answer", startedAt: "2026-12-16T10:00:02.000Z", durationMs: 1200, status: "ok", model: "z-ai/glm-5.3-flash", provider: "cheapest", tokensIn: 300, tokensOut: 80, costUsdMicro: 60, ttftMs: 280 },
];

describe("run timeline (D19.M1.2, T1-1)", () => {
  it("a fixture run produces a schema-valid timeline with correct totals", () => {
    const timeline = buildRunTimeline(RUN, STEPS, { offset: 0, limit: 50 });
    expect(validateRunTimeline(timeline)).toEqual([]);
    expect(timeline.totals).toEqual({ steps: 3, modelCalls: 2, toolCalls: 1, errors: 1, tokensIn: 420, tokensOut: 120, costUsdMicro: 95 });
    expect(timeline.steps[0]).toMatchObject({ index: 0, kind: "model_call", ttftMs: 310 });
    expect(timeline.outcome).toBe("completed");
  });

  it("the schema validator rejects a timeline without an outcome or with a bad step kind", () => {
    const timeline = buildRunTimeline(RUN, STEPS, { offset: 0, limit: 50 });
    const broken = { ...timeline, outcome: undefined, steps: [{ ...timeline.steps[0], kind: "magic" }] };
    expect(validateRunTimeline(broken).length).toBeGreaterThan(0);
  });

  it("pages a 2,000-step run and caps the page size", () => {
    const many: TimelineStepInput[] = Array.from({ length: 2000 }, (_, i) => ({
      kind: "tool_call", name: `tool.${i}`, startedAt: "2026-12-16T10:00:00.000Z", durationMs: 1, status: "ok",
    }));
    const page = buildRunTimeline(RUN, many, { offset: 1800, limit: 5000 });
    expect(page.steps).toHaveLength(MAX_TIMELINE_PAGE);
    expect(page.page).toEqual({ offset: 1800, limit: MAX_TIMELINE_PAGE, total: 2000, nextOffset: null });
    const first = buildRunTimeline(RUN, many, { offset: 0, limit: 200 });
    expect(first.page.nextOffset).toBe(200);
    expect(first.steps[0]?.index).toBe(0);
    expect(validateRunTimeline(page)).toEqual([]);
  });

  it("keeps timing as durations, never as differences of wall-clock timestamps", () => {
    const timeline = buildRunTimeline(RUN, STEPS, { offset: 0, limit: 50 });
    expect(timeline.steps.every((s) => s.durationMs >= 0)).toBe(true);
    const skewed: TimelineStepInput[] = [{ ...STEPS[0]!, durationMs: -5 }];
    expect(validateRunTimeline(buildRunTimeline(RUN, skewed, { offset: 0, limit: 50 })).length).toBeGreaterThan(0);
  });
});
