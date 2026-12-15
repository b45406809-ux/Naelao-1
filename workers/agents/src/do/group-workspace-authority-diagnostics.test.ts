import { describe, expect, it } from "vitest";
import { classifyGroupWorkspaceAuthorityStage, groupWorkspaceAuthorityFailureLog } from "./NaelaoAgentDO.js";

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

  it("preserves the fixed missing-stage-header enum without forwarding arbitrary headers", () => {
    expect(groupWorkspaceAuthorityFailureLog({
      requestId: "qa-request-3",
      status: 404,
      errorCode: "not_found",
      downstreamStage: classifyGroupWorkspaceAuthorityStage(404, "not_found", null),
    })).toEqual({
      event: "group_workspace_authority_failed",
      request_id: "qa-request-3",
      downstream_status: 404,
      downstream_error_code: "not_found",
      downstream_stage: "spaces_worker_stage_header_missing",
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

  it("keeps unmarked downstream failures unclassified and trusts explicit stage markers", () => {
    expect(classifyGroupWorkspaceAuthorityStage(404, "not_found", null)).toBe("spaces_worker_stage_header_missing");
    expect(classifyGroupWorkspaceAuthorityStage(403, "forbidden", null)).toBe("spaces_worker_stage_header_missing");
    expect(classifyGroupWorkspaceAuthorityStage(500, "internal_error", null)).toBe("spaces_worker_stage_header_missing");
    expect(classifyGroupWorkspaceAuthorityStage(404, "not_found", "space_do_route_unmatched")).toBe("space_do_route_unmatched");
    expect(classifyGroupWorkspaceAuthorityStage(404, "not_found", "space_do_path_shape_mismatch")).toBe("space_do_path_shape_mismatch");
    expect(classifyGroupWorkspaceAuthorityStage(404, "not_found", "space_do_runtime_marker_probe_missing")).toBe("space_do_runtime_marker_probe_missing");
    expect(classifyGroupWorkspaceAuthorityStage(404, "not_found", "space_do_authority_post_probe_matched")).toBe("space_do_authority_post_probe_matched");
    expect(classifyGroupWorkspaceAuthorityStage(404, "not_found", "space_do_authority_post_probe_session_owner_guard")).toBe("space_do_authority_post_probe_session_owner_guard");
    expect(groupWorkspaceAuthorityFailureLog({ downstreamStage: "space_do_authority_post_probe_session_owner_guard" }).downstream_stage).toBe("space_do_authority_post_probe_session_owner_guard");
    expect(classifyGroupWorkspaceAuthorityStage(404, "not_found", "space_do_authority_post_probe_marker_unrecognized")).toBe("space_do_authority_post_probe_marker_unrecognized");
    expect(classifyGroupWorkspaceAuthorityStage(404, "not_found", "space_do_pre_dispatch_session_owner_guard")).toBe("space_do_pre_dispatch_session_owner_guard");
    expect(classifyGroupWorkspaceAuthorityStage(404, "not_found", "private-id")).toBe("spaces_worker_stage_header_unrecognized");
    expect(classifyGroupWorkspaceAuthorityStage(404, "not_found", "downstream_error_unclassified")).toBe("downstream_error_unclassified");
  });
});
