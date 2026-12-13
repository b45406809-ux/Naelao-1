import { describe, expect, it } from "vitest";
import { consumeWhatsAppLoginLink } from "./product-login-link";

describe("WhatsApp product-login link", () => {
  it("reads the token from the fragment and removes it from the retained URL", () => {
    const result = consumeWhatsAppLoginLink("https://app.example.invalid/p/store/login?campaign=synthetic#wa_token=synthetic-bearer");
    expect(result.token).toBe("synthetic-bearer");
    expect(result.cleanHref).toBe("https://app.example.invalid/p/store/login?campaign=synthetic");
    expect(result.cleanHref).not.toContain("synthetic-bearer");
  });

  it("removes a legacy query token before retaining the URL", () => {
    const result = consumeWhatsAppLoginLink("https://app.example.invalid/p/store/login?wa_token=old-synthetic-bearer&campaign=synthetic");
    expect(result.token).toBe("old-synthetic-bearer");
    expect(result.cleanHref).toBe("https://app.example.invalid/p/store/login?campaign=synthetic");
    expect(result.cleanHref).not.toContain("old-synthetic-bearer");
  });
});
