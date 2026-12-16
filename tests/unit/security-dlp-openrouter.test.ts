import { describe, expect, it } from "vitest";
import { EgressDlpBlockError, scanAndScrubEgress } from "../../packages/security/src/dlp.js";

// D14-03 / D14.M3.1 T0-4: an OpenRouter key in an outbound payload is blocked by DLP.
// Spec: docs/specs/naelao-master-spec.md lines 5525-5535 (D14.M3.1). Evidence level: unit (no network).
const KEY = "sk-or-v1-" + "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";

describe("egress DLP: OpenRouter keys (T0-4)", () => {
  it("blocks an sk-or-v1 key in a nested body string", () => {
    expect(() => scanAndScrubEgress({ body: { note: `use ${KEY} now` } }, "block")).toThrow(EgressDlpBlockError);
  });

  it("redacts the key in redact mode and reports the rule without the value", () => {
    const result = scanAndScrubEgress(`key=${KEY}`);
    expect(result.payload).toBe("key=[REDACTED_OPENROUTER_KEY]");
    expect(result.findings).toEqual([{ rule: "openrouter_key", count: 1 }]);
    expect(JSON.stringify(result)).not.toContain("a1b2c3d4");
  });

  it("does not block short text that only starts with sk-or-", () => {
    expect(scanAndScrubEgress("sk-or-test", "block").findings).toEqual([]);
  });
});
