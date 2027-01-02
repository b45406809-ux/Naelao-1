import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import VoicePrivacyPage from "./page";
import { VOICE_PRIVACY_TEXT } from "@/lib/voice-privacy";

vi.mock("next/headers", () => ({ cookies: () => ({ get: () => undefined }), headers: () => new Headers() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not found"); } }));

afterEach(() => vi.unstubAllEnvs());

describe("voice privacy page", () => {
  it("shows the approved wording on staging", () => {
    vi.stubEnv("NEXT_PUBLIC_VOICE_PRIVACY", "1");
    expect(renderToStaticMarkup(<VoicePrivacyPage />)).toContain(VOICE_PRIVACY_TEXT.replace(/'/g, "&#x27;"));
  });
  it("does not exist without the flag", () => expect(() => VoicePrivacyPage()).toThrow("not found"));
});
