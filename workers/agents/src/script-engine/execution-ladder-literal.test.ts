import { describe, expect, it } from "vitest";
import { classifyExecutionRoute } from "./execution-ladder.js";

/**
 * D08.M1.a ruling (a), 2026-12-20: `$(` inside single quotes is literal in bash and must not escalate.
 * Inside double quotes, or outside quotes, `$(` runs a command and stays Tier 6.
 */
describe("D08.M1.a literal substitution inside single quotes", () => {
  it("single-quoted $( stays Tier 1", () => {
    expect(classifyExecutionRoute("echo '$(touch nope)'").tier).toBe(1);
  });

  it("single-quoted $( after a normal command stays Tier 1", () => {
    expect(classifyExecutionRoute("echo 'a' && echo 'literal $(x)'").tier).toBe(1);
  });

  it("double-quoted $( still runs and stays Tier 6", () => {
    expect(classifyExecutionRoute('echo "$(touch nope)"').tier).toBe(6);
  });

  it("unquoted $( stays Tier 6", () => {
    expect(classifyExecutionRoute("echo $(touch nope)").tier).toBe(6);
  });

  it("an apostrophe inside double quotes does not hide a real substitution", () => {
    expect(classifyExecutionRoute("echo \"it's\" $(touch nope)").tier).toBe(6);
  });

  it("a quoted-heredoc body with $( is literal and stays Tier 1", () => {
    expect(classifyExecutionRoute("cat <<'EOF'\nliteral $(touch nope)\nEOF").tier).toBe(1);
  });

  it("an unquoted heredoc body with $( still runs and stays Tier 6", () => {
    expect(classifyExecutionRoute("cat <<EOF\nliteral $(touch nope)\nEOF").tier).toBe(6);
  });

  it("a real substitution after a single-quoted literal still stays Tier 6", () => {
    expect(classifyExecutionRoute("echo '$(a)' $(touch nope)").tier).toBe(6);
  });
});

/**
 * D08.M1.a ruling (a), 2026-12-20, arithmetic half: `$((…))` with no nested command or parenthesis runs no
 * command, so it stays Tier 1. Any `$(` or backtick inside it still escalates.
 */
describe("D08.M1.a pure arithmetic expansion", () => {
  it("pure arithmetic expansion stays Tier 1", () => {
    expect(classifyExecutionRoute("echo $((1+2))").tier).toBe(1);
  });

  it("arithmetic containing a command substitution stays Tier 6", () => {
    expect(classifyExecutionRoute("echo $(( $(touch nope) ))").tier).toBe(6);
  });

  it("arithmetic with a nested parenthesis is not blanked and stays Tier 6", () => {
    expect(classifyExecutionRoute("echo $(( (1+2) * 3 ))").tier).toBe(6);
  });
});
