import { describe, expect, it } from "vitest";
import { partnerActions } from "./partners";

const labels = (status: Parameters<typeof partnerActions>[0]["status"], field = "agency") => partnerActions({ status, field }).map(action => action.label);

describe("partner review buttons", () => {
  it("offers only the steps the server accepts", () => {
    expect(labels("applied")).toEqual(["Approve", "Reject"]);
    expect(labels("approved")).toEqual(["Suspend"]);
    expect(labels("suspended")).toEqual(["Restore"]);
    expect(labels("rejected")).toEqual([]);
    expect(labels("left")).toEqual([]);
  });
  it("never offers to approve a regulated field", () => {
    expect(labels("applied", "law")).toEqual(["Reject"]);
    expect(labels("suspended", "health")).toEqual([]);
  });
});
