import { describe, expect, it } from "vitest";
import { isStagingContainerFixture, STAGING_CONTAINER_PROJECT, STAGING_CONTAINER_SPACE } from "./staging-container-smoke.js";

describe("staging-only smoke fixture", () => {
  it("allows only the exact staging fixture with QA enabled", () => {
    expect(isStagingContainerFixture("staging", "true", STAGING_CONTAINER_SPACE, STAGING_CONTAINER_PROJECT)).toBe(true);
    expect(isStagingContainerFixture("production", "true", STAGING_CONTAINER_SPACE, STAGING_CONTAINER_PROJECT)).toBe(false);
    expect(isStagingContainerFixture("staging", "false", STAGING_CONTAINER_SPACE, STAGING_CONTAINER_PROJECT)).toBe(false);
    expect(isStagingContainerFixture("staging", "true", "other-space", STAGING_CONTAINER_PROJECT)).toBe(false);
    expect(isStagingContainerFixture("staging", "true", STAGING_CONTAINER_SPACE, "other-bot")).toBe(false);
  });
});
