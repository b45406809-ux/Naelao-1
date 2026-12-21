import { describe, expect, it } from "vitest";
import { userFacingErrorMessage } from "./user-facing-errors";

describe("userFacingErrorMessage", () => {
  it("reports a group authority 503 as a run start failure, not a model outage", () => {
    const message = userFacingErrorMessage(new Error('Agent run failed (503): {"error_code":"group_authority_unavailable"}'));
    expect(message).toMatch(/shared workspace could not be verified/);
    expect(message).not.toMatch(/model service/i);
  });

  it("keeps the model outage message for other 503 failures", () => {
    expect(userFacingErrorMessage(new Error("Agent run failed (503): upstream"))).toMatch(/model service is temporarily unavailable/);
  });

  it("says an expired approval expired and nothing ran, not that the run is gone", () => {
    expect(userFacingErrorMessage("approval_expired", "approval_expired")).toBe(
      "This approval expired before the paused work could resume, so nothing was run. Ask again if it is still needed.",
    );
  });
});
