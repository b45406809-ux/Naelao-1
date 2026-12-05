import { describe, expect, it } from "vitest";
import { groupWorkspaceAuthorityFailureLog } from "./NaelaoAgentDO.js";

describe("group workspace authority diagnostics", () => {
  it("logs only the correlation id and downstream status", () => {
    expect(groupWorkspaceAuthorityFailureLog({ requestId: "qa-request-1", status: 401 })).toEqual({
      event: "group_workspace_authority_failed",
      request_id: "qa-request-1",
      downstream_status: 401,
    });
  });

  it("logs only a sanitized exception class when the internal call throws", () => {
    expect(groupWorkspaceAuthorityFailureLog({ requestId: "qa-request-2", exceptionName: "TypeError" })).toEqual({
      event: "group_workspace_authority_failed",
      request_id: "qa-request-2",
      exception_name: "TypeError",
    });
  });

  it("drops unsafe identifiers, status values, and exception text", () => {
    expect(groupWorkspaceAuthorityFailureLog({
      requestId: "private user id",
      status: 700,
      exceptionName: "token=secret",
    })).toEqual({ event: "group_workspace_authority_failed" });
  });
});
