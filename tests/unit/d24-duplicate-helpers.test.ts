import { describe, expect, it } from "vitest";
import * as http from "@naelao/http";
import * as security from "@naelao/security";
import * as emailSsrf from "../../workers/email/src/ssrf.ts";
import * as routerBody from "../../workers/router/src/routes/bounded-request-body.ts";

// D24.M8 / D24-06: one implementation of each shared security helper. The old import paths must
// re-export the canonical functions, so a fix lands once. Failing until the owning lane wires them.

describe("duplicate security and body helpers (D24-06)", () => {
  it("the router's bounded body reader is the shared @naelao/http implementation", () => {
    expect(routerBody.readBoundedRequestBytes).toBe(http.readBoundedRequestBytes);
    expect(routerBody.RequestBodyTooLargeError).toBe(http.RequestBodyTooLargeError);
  });

  it("the email worker's private-host check is the shared @naelao/security implementation", () => {
    expect(emailSsrf.isPrivateHost).toBe(security.isPrivateNetworkAddress);
  });

  it("the email worker's private-host check agrees with the shared check on a corpus", () => {
    const corpus = ["127.0.0.1", "10.0.0.5", "192.168.1.1", "172.16.0.9", "169.254.169.254", "0.0.0.0", "::1", "fd00::1", "8.8.8.8", "example.com", "1.1.1.1"];
    for (const host of corpus) {
      expect(emailSsrf.isPrivateHost(host), host).toBe(security.isPrivateNetworkAddress(host));
    }
  });
});
