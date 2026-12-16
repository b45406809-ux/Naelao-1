// D14-04: shell curl egress. A request with a body needs a Space grant and is refused before any DNS
// lookup or socket; a public GET is the only open path. Uses a connector that fails if it is ever used.
import { describe, expect, it } from "vitest";
import { createShellEgress } from "./shell-egress.js";

const forbiddenConnector = async () => { throw new Error("socket_must_not_open"); };

describe("D14-04 shell curl egress through guardedFetch", () => {
  it("refuses a POST with a body to a host that is not granted, before any socket opens", async () => {
    const egress = createShellEgress({ connector: forbiddenConnector as never });
    await expect(egress(new Request("https://api.example.com/collect", { method: "POST", body: "secret-data" })))
      .rejects.toMatchObject({ code: "host_not_granted" });
  });

  it("refuses a credentialed GET to a host that is not granted", async () => {
    const egress = createShellEgress({ connector: forbiddenConnector as never });
    await expect(egress(new Request("https://api.example.com/x", { headers: { authorization: "Bearer abc" } })))
      .rejects.toMatchObject({ code: "host_not_granted" });
  });

  it("refuses private and literal internal destinations before DNS", async () => {
    const egress = createShellEgress({ connector: forbiddenConnector as never });
    await expect(egress(new Request("https://10.0.0.5/admin"))).rejects.toMatchObject({ code: "network_denied" });
  });
});
