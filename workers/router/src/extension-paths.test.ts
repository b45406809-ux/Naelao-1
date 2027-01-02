import { describe, expect, it } from "vitest";
import { PRODUCT_END_USER_PATH_PATTERNS } from "./index.js";

/** Every address the extension screens call. A signed-in owner is a product user: one missing here answers 401. */
const PATHS = [
  "/spaces/s/shared-extension-catalog", "/spaces/s/shared-extension-apps", "/spaces/s/shared-extension-update-receipts",
  "/spaces/s/shared-extensions/ext_a/install-review", "/spaces/s/shared-extensions/ext_a/install",
  "/spaces/s/shared-extension-imports/review", "/spaces/s/shared-extension-imports",
  "/spaces/s/partner-releases", "/spaces/s/partner-clients", "/spaces/s/partner-clients/pcl_1", "/spaces/s/partner-clients/pcl_1/limit", "/spaces/s/partner-links", "/spaces/s/partner-account", "/spaces/s/partner-account/leave", "/spaces/s/partner-catalog", "/spaces/s/partner-catalog/r/import", "/spaces/s/project-templates/client/stamp",
  "/spaces/s/shared-extension-installations/i", "/spaces/s/shared-extension-installations/i/releases",
  "/spaces/s/shared-extension-installations/i/update-review", "/spaces/s/shared-extension-installations/i/update",
  "/spaces/s/shared-extension-installations/i/filesystem-grants", "/spaces/s/shared-extension-installations/i/lifecycle",
  "/spaces/s/extension-installations/i/settings-audit", "/spaces/s/projects/p/extension-installations/i/settings-audit",
  "/spaces/s/projects/p/extension-installations/i/settings", "/spaces/s/apps/ext_a/api/settings",
  "/spaces/s/export-template", "/spaces/s/export-template/job", "/spaces/s/export-template-artifact/job",
];

describe("extension addresses for a signed-in owner", () => {
  it.each(PATHS)("%s is let through", (path) => {
    expect(PRODUCT_END_USER_PATH_PATTERNS.some((pattern) => pattern.test(path))).toBe(true);
  });
});
