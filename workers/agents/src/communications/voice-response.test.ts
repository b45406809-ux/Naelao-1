import { describe, it, expect } from "vitest";
import { renderExtensionVoiceResponse as render } from "./voice-response.js";
describe("extension-owned voice presentation", () => {
  it("renders extension-selected prompts and digit counts with host-owned callbacks", () => {
    expect(
      render(
        { actions: [{ type: "gather", text: "Choose an option", digits: 3 }] },
        "https://host/menu"
      )
    ).toContain('numDigits="3"');
    expect(
      render(
        { actions: [{ type: "say", text: "<script>&" }, { type: "hangup" }] },
        "https://host/menu"
      )
    ).toBe("<Say>&lt;script&gt;&amp;</Say><Hangup/>");
  });
  it("renders only the bounded Twilio man/woman Say styles", () => {
    expect(render({ actions: [
      { type: "say", text: "Welcome", style: "woman" },
      { type: "gather", text: "Choose one", input: "dtmf", digits: 1, style: "man" },
    ] }, "https://host/menu")).toBe('<Say voice="woman">Welcome</Say><Gather input="dtmf" numDigits="1" timeout="10" action="https://host/menu" method="POST"><Say voice="man">Choose one</Say></Gather><Hangup/>');
    expect(() => render({ actions: [{ type: "say", text: "Hi", style: "Polly.Joanna" }] }, "/menu")).toThrow();
  });
  it("rejects executable TwiML, arbitrary URLs and unauthorized financial call actions", () => {
    for (const value of [
      "<Dial>evil</Dial>",
      { actions: [{ type: "dial", number: "+19005550100" }] },
      {
        actions: [
          { type: "gather", text: "Hi", digits: 1, url: "https://evil" },
        ],
      },
      { actions: [{ type: "say", text: "x".repeat(2001) }] },
    ])
      expect(() => render(value, "https://host/menu")).toThrow();
  });
});

// D13.8.8: the customer call path applies the AI disclosure on answer and the consent policy.
import { renderCustomerVoiceResponse } from "./voice-response.js";
import { AI_DISCLOSURE_TEXT } from "../voice/call-consent.js";
describe("D13.8.8 customer call consent wiring", () => {
  const plan = { actions: [{ type: "say", text: "Hello" }, { type: "hangup" }] };
  it("prepends the AI disclosure on answer by default", () => {
    const xml = renderCustomerVoiceResponse(plan, "https://host/menu", { event: "answer", policy: {} });
    expect(xml).toBe(`<Say>${AI_DISCLOSURE_TEXT}</Say><Say>Hello</Say><Hangup/>`.replace("'", "&apos;"));
  });
  it("does not repeat the disclosure on menu callbacks", () => {
    expect(renderCustomerVoiceResponse(plan, "https://host/menu", { event: "menu", policy: {} }))
      .toBe("<Say>Hello</Say><Hangup/>");
  });
  it("leaves the disclosure out when the owner switched it off explicitly", () => {
    expect(renderCustomerVoiceResponse(plan, "https://host/menu", { event: "answer", policy: { aiDisclosure: false } }))
      .toBe("<Say>Hello</Say><Hangup/>");
  });
  it("denied consent is keypad-only: speech gathers are refused before TwiML is built", () => {
    const speech = { actions: [{ type: "gather", text: "Say your name", input: "speech" }] };
    expect(() => renderCustomerVoiceResponse(speech, "https://host/menu", { event: "menu", policy: { allowSpeechInput: true, recordingConsent: "denied" } }))
      .toThrow("invalid_extension_voice_action");
    expect(() => renderCustomerVoiceResponse(speech, "https://host/menu", { event: "menu", policy: { allowSpeechInput: true } }))
      .not.toThrow();
  });
});
