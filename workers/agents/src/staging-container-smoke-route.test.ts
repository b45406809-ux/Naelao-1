import { describe, expect, it, vi } from "vitest";
import { STAGING_CONTAINER_PROJECT as project, STAGING_CONTAINER_SPACE as space } from "@naelao/types";
import worker from "./index.js";

describe("fixed staging container smoke route", () => {
  const path = (spaceId = space, projectId = project) =>
    `https://agents.test/spaces/${spaceId}/projects/${projectId}/staging-container-smoke`;

  it.each([
    ["production", "true", path()],
    ["staging", "false", path()],
    ["staging", "true", path("different-space")],
    ["staging", "true", path(space, "different-bot")],
  ])("does not dispatch for %s / %s / %s", async (ENVIRONMENT, QA_SEED_ENABLED, url) => {
    const dispatch = vi.fn();
    const response = await worker.fetch(new Request(url, { method: "POST" }), {
      ENVIRONMENT, QA_SEED_ENABLED, PLATFORM_SECRET: "qa-fixture",
      NAELAO_AGENT_DO: { get: dispatch },
    } as never, {} as never);
    expect(response.status).toBe(404);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("requires verified product auth even on the exact QA Bot", async () => {
    const dispatch = vi.fn();
    const response = await worker.fetch(new Request(path(), { method: "POST" }), {
      ENVIRONMENT: "staging", QA_SEED_ENABLED: "true", PLATFORM_SECRET: "qa-fixture",
      NAELAO_AGENT_DO: { get: dispatch },
    } as never, {} as never);
    expect([401, 403]).toContain(response.status);
    expect(dispatch).not.toHaveBeenCalled();
  });
});
