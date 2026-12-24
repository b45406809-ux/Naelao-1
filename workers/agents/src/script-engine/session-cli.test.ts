import { describe, expect, it } from "vitest";
import { interceptPlatformCli } from "./virtual-cli.js";
import { isReadSafeOperation } from "./assistant-access.js";

describe("the planner's words for its other sessions and projects", () => {
  it("parses tell and say", () => {
    expect(interceptPlatformCli('naelao project sessions tell all --message "Short answers only" --stop'))
      .toEqual({ operation: "project_journal.tell_session", params: { session_id: "all", message: "Short answers only", stop: true } });
    expect(interceptPlatformCli('naelao project say "Launch plan" --message "We launch Tuesday."'))
      .toEqual({ operation: "project_journal.say_in_project", params: { project: "Launch plan", message: "We launch Tuesday." } });
  });

  it("does not treat either as a read", () => {
    expect(isReadSafeOperation("project_journal.tell_session")).toBe(false);
    expect(isReadSafeOperation("project_journal.say_in_project")).toBe(false);
  });
});
