import { describe, expect, it } from "vitest";
import { groupWorkspaceAuthorityFailureLog } from "./NaelaoAgentDO.js";

describe("group workspace authority diagnostics", () => {
  it("logs only the correlation id, downstream status, error code, and allowlisted stage", () => {
    expect(groupWorkspaceAuthorityFailureLog({ requestId: "qa-request-1", status: 404, errorCode: "not_found", downstreamStage: "space_do_route_unmatched" })).toEqual({
      event: "group_workspace_authority_failed",
      request_id: "qa-request-1",
      downstream_status: 404,
      downstream_error_code: "not_found",
      downstream_stage: "space_do_route_unmatched",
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
      errorCode: "private user text",
      downstreamStage: "private-user-stage",
      exceptionName: "token=secret",
    })).toEqual({ event: "group_workspace_authority_failed" });
  });
});
