import { describe, expect, it } from "vitest";
import { isTransientRunPollFailureStatus } from "./run-poll-recovery";

describe("isTransientRunPollFailureStatus", () => {
  it.each([0, 408, 425, 429, 500, 502, 503])("keeps the durable run recoverable after status %i", status => {
    expect(isTransientRunPollFailureStatus(status)).toBe(true);
  });

  it.each([400, 401, 403, 404, 409])("does not classify status %i as a transient poll failure", status => {
    expect(isTransientRunPollFailureStatus(status)).toBe(false);
  });
});
