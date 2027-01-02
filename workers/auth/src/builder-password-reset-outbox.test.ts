import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildBuilderPasswordResetLink } from "./password-reset-link.js";

describe("buildBuilderPasswordResetLink", () => {
  it("builds the configured staging dashboard URL and encodes the token", () => {
    const wranglerConfig = readFileSync(
      new URL("../wrangler.toml", import.meta.url),
      "utf8"
    );
    const stagingDashboardUrl = wranglerConfig.match(
      /\[env\.staging\][\s\S]*?BUILDER_DASHBOARD_URL = "([^"]+)"/
    )?.[1];

    expect(
      buildBuilderPasswordResetLink(stagingDashboardUrl, "reset/token+value")
    ).toBe(
      "\n\nOr click this link: https://naelao-dashboard-staging.pages.dev/reset-password#token=reset%2Ftoken%2Bvalue"
    );
  });

  it("omits the clickable URL when no dashboard URL is configured", () => {
    expect(buildBuilderPasswordResetLink(undefined, "reset-token")).toBe("");
  });
});
