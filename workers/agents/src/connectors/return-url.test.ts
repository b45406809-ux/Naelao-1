import { describe, expect, it } from "vitest";
import { isTrustedConnectorReturnUrl } from "../index.js";

describe("where a hosted app sign-in may return", () => {
  const env = { PLATFORM_APEX: "naelao.com", PRODUCT_SHELL_URL: "https://naelao-shell-staging.pages.dev" } as never;
  it("returns to the configured app and the platform's own domains only", () => {
    expect(isTrustedConnectorReturnUrl("https://naelao-shell-staging.pages.dev/connectors", env)).toBe(true);
    expect(isTrustedConnectorReturnUrl("https://app.naelao.com/connectors", env)).toBe(true);
    for (const url of ["https://other.pages.dev/connectors", "https://naelao-shell-staging.pages.dev.evil.test/x",
      "http://naelao-shell-staging.pages.dev/x", "https://user@naelao-shell-staging.pages.dev/x", "javascript:alert(1)"]) {
      expect(isTrustedConnectorReturnUrl(url, env)).toBe(false);
    }
  });
});
