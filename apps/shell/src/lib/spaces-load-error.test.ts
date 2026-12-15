import { describe, expect, it } from "vitest";
import { ApiError } from "./request";
import { describeSpacesLoadFailure } from "./spaces-load-error";

describe("Spaces load recovery", () => {
  it.each([
    [401, "confirm your sign-in"],
    [403, "doesn’t have access"],
    [0, "couldn’t reach the server"],
    [429, "Too many requests"],
    [503, "Spaces service didn’t respond"],
  ])("explains a failed request with status %s without showing raw errors", (status, expected) => {
    const shown = describeSpacesLoadFailure(new ApiError("sensitive provider payload", status, undefined, "request.safe-1"));
    expect(shown.detail).toContain(expected);
    expect(shown.detail).not.toContain("sensitive");
    expect(shown.reference).toBe("request.safe-1");
  });

  it("does not show an untrusted reference or guess a status", () => {
    const result = describeSpacesLoadFailure(new ApiError("raw", 500, undefined, "invalid key token"));
    expect(result).not.toHaveProperty("reference");
    expect(describeSpacesLoadFailure(new Error("private")).detail).not.toContain("private");
  });
});
