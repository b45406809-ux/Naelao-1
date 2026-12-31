import { describe, expect, it } from "vitest";
import { userFacingErrorMessage } from "./user-facing-errors";

describe("userFacingErrorMessage", () => {
  it("reports a group authority 503 as a run start failure, not a model outage", () => {
    const message = userFacingErrorMessage(new Error('Agent run failed (503): {"error_code":"group_authority_unavailable"}'));
    expect(message).toMatch(/shared workspace could not be verified/);
    expect(message).not.toMatch(/model service/i);
  });

  it("blames the model only when the failure names it", () => {
    expect(userFacingErrorMessage(new Error("reasoner gateway error 503"))).toMatch(/model service is temporarily unavailable/);
    expect(userFacingErrorMessage(new Error("Composio returned 502"))).toMatch(/connected app did not respond/);
    expect(userFacingErrorMessage(new Error("Request failed (502)"))).toMatch(/Naelao could not finish/);
    expect(userFacingErrorMessage(new Error("Agent run failed (503): upstream"))).not.toMatch(/model service/);
  });

  it("says an expired approval expired and nothing ran, not that the run is gone", () => {
    expect(userFacingErrorMessage("approval_expired", "approval_expired")).toBe(
      "This approval expired before the paused work could resume, so nothing was run. Ask again if it is still needed.",
    );
  });
});
