import { describe, expect, it } from "vitest";
import { LOCALE_COOKIE, resolveUserLocale } from "./user-locale";

describe("user locale for the root layout (D22.W10)", () => {
  it("defaults to English left-to-right when no locale is stored", () => {
    expect(resolveUserLocale(undefined)).toEqual({ locale: "en", dir: "ltr" });
    expect(resolveUserLocale(null)).toEqual({ locale: "en", dir: "ltr" });
  });

  it("resolves the Arabic locale and its regional variants to right-to-left", () => {
    expect(resolveUserLocale("ar")).toEqual({ locale: "ar", dir: "rtl" });
    expect(resolveUserLocale("ar-EG")).toEqual({ locale: "ar", dir: "rtl" });
  });

  it("falls back to English for an unsupported locale", () => {
    expect(resolveUserLocale("fr")).toEqual({ locale: "en", dir: "ltr" });
  });

  it("names the cookie the layout reads", () => {
    expect(LOCALE_COOKIE).toBe("naelao_locale");
  });
});
