import { describe, expect, it } from "vitest";
import { classifyExecutionRoute } from "./execution-ladder.js";

/**
 * D08.8.4 ruling (b): the just-bash shell implements `set`, `yq`, `tar`, `zip` and `unzip`, but the production
 * virtual-posix shell cannot run them. They are Tier 1 only when just-bash is the active shell. The default
 * (`justBash` omitted or false) must keep the production classification unchanged.
 */

const JUST_BASH_ONLY = ["set -e", "yq '.a' x.yaml", "tar -czf out.tgz src", "zip -r out.zip src", "unzip -l out.zip"];

describe("Execution Ladder with the just-bash shell active (D08.8.4 ruling b)", () => {
  it("classifies just-bash-only commands as Tier 1 when justBash is true", () => {
    for (const command of JUST_BASH_ONLY) {
      expect(classifyExecutionRoute(command, { justBash: true }), command).toMatchObject({ tier: 1, engine: "sqlite_fs" });
    }
  });

  it("keeps just-bash-only commands at Tier 6 when justBash is false or omitted", () => {
    for (const command of JUST_BASH_ONLY) {
      expect(classifyExecutionRoute(command, { justBash: false }).tier, command).toBe(6);
      expect(classifyExecutionRoute(command).tier, command).toBe(6);
    }
  });

  it("a mixed command stays Tier 1 with just-bash only when every command word is local or a just-bash extra", () => {
    expect(classifyExecutionRoute("set -e; tar -czf o.tgz src; cat o.tgz", { justBash: true }).tier).toBe(1);
    expect(classifyExecutionRoute("set -e; tar -czf o.tgz src", { justBash: false }).tier).toBe(6);
  });

  it("a just-bash-only command in an unparseable shell is Tier 1 only with justBash true", () => {
    expect(classifyExecutionRoute("printf '%s\\n' g*.txt; zip -r o.zip src", { justBash: true }).tier).toBe(1);
    expect(classifyExecutionRoute("printf '%s\\n' g*.txt; zip -r o.zip src").tier).toBe(6);
  });

  it("native and unknown commands stay Tier 6 with justBash true", () => {
    expect(classifyExecutionRoute("set -e; make install", { justBash: true }).tier).toBe(6);
    expect(classifyExecutionRoute("tar -czf o.tgz src; git status", { justBash: true }).tier).toBe(6);
    expect(classifyExecutionRoute("printf '%s\\n' g*.txt; make install", { justBash: true }).tier).toBe(6);
  });
});
