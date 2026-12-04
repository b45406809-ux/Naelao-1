import { describe, expect, it } from "vitest";
import { groupPoolAdmissionDisposition } from "./group-pool-admission.js";

describe("group pool admission", () => {
  it("uses caller billing when the host pool is disabled or its cap is exhausted", () => {
    expect(groupPoolAdmissionDisposition(false, 200)).toBe("caller");
    expect(groupPoolAdmissionDisposition(true, 402)).toBe("caller");
  });

  it("uses the host pool only after a successful host project reservation", () => {
    expect(groupPoolAdmissionDisposition(true, 200)).toBe("host_pool");
    expect(groupPoolAdmissionDisposition(true, 204)).toBe("host_pool");
  });

  it("fails closed when the host spend service is unavailable", () => {
    expect(groupPoolAdmissionDisposition(true, 503)).toBe("unavailable");
  });
});
