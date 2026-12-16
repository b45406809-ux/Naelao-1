import { describe, expect, it } from "vitest";
import { parseAuthenticationResults, senderVerified, type AuthVerdicts } from "./auth-results.js";

const h = (...values: string[]) => values.map((value) => ({ key: "Authentication-Results", value }));
const none: AuthVerdicts = { spf: "none", dkim: "none", dmarc: "none" };

describe("parseAuthenticationResults (D12b.M1.2)", () => {
  it("reads spf, dkim and dmarc verdicts from the receiver's header", () => {
    const verdict = parseAuthenticationResults(h(
      "mx.naelao.example; spf=pass (sender IP is 203.0.113.5) smtp.mailfrom=customer.example; dkim=pass header.d=customer.example header.s=s1; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=customer.example",
    ));
    expect(verdict).toEqual({ spf: "pass", dkim: "pass", dmarc: "pass" });
  });

  it("returns fail, softfail and temperror verbatim", () => {
    const verdict = parseAuthenticationResults(h(
      "mx.naelao.example; spf=softfail smtp.mailfrom=x.example; dkim=fail header.d=x.example; dmarc=fail header.from=x.example",
    ));
    expect(verdict).toEqual({ spf: "softfail", dkim: "fail", dmarc: "fail" });
    expect(parseAuthenticationResults(h("mx; spf=temperror; dkim=permerror; dmarc=none"))).toEqual({
      spf: "temperror", dkim: "permerror", dmarc: "none",
    });
  });

  it("returns none for every method when the header is missing", () => {
    expect(parseAuthenticationResults([])).toEqual(none);
    expect(parseAuthenticationResults([{ key: "Subject", value: "hi" }])).toEqual(none);
  });

  it("ignores a forged Authentication-Results header injected by the sender below the receiver's", () => {
    const verdict = parseAuthenticationResults(h(
      "mx.naelao.example; spf=fail; dkim=none; dmarc=fail",
      "forged.example; spf=pass; dkim=pass; dmarc=pass",
    ));
    expect(verdict).toEqual({ spf: "fail", dkim: "none", dmarc: "fail" });
  });

  it("does not read ARC-Authentication-Results as the receiver verdict", () => {
    const verdict = parseAuthenticationResults([
      { key: "ARC-Authentication-Results", value: "i=1; forged.example; dmarc=pass" },
    ]);
    expect(verdict).toEqual(none);
  });

  it("treats an unexpected authserv-id as untrusted when one is configured", () => {
    const headers = h("evil.example; dmarc=pass; spf=pass; dkim=pass");
    expect(parseAuthenticationResults(headers, { trustedAuthServId: "mx.naelao.example" })).toEqual(none);
    expect(parseAuthenticationResults(h("mx.naelao.example; dmarc=pass"), { trustedAuthServId: "mx.naelao.example" }))
      .toEqual({ spf: "none", dkim: "none", dmarc: "pass" });
  });

  it("is case-insensitive for header names and method values", () => {
    expect(parseAuthenticationResults([{ key: "AUTHENTICATION-RESULTS", value: "mx; DMARC=PASS" }]).dmarc).toBe("pass");
  });

  it("maps unknown result words to unknown instead of pass", () => {
    expect(parseAuthenticationResults(h("mx; dmarc=bogus")).dmarc).toBe("unknown");
  });
});

describe("senderVerified", () => {
  it("is true only for a DMARC pass", () => {
    expect(senderVerified({ spf: "pass", dkim: "pass", dmarc: "pass" })).toBe(true);
    expect(senderVerified({ spf: "pass", dkim: "pass", dmarc: "none" })).toBe(false);
    expect(senderVerified({ spf: "pass", dkim: "fail", dmarc: "fail" })).toBe(false);
    expect(senderVerified(none)).toBe(false);
  });
});
