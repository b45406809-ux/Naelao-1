import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DiscordAttachmentSupport, discordAttachmentSupportCopy, type DiscordInboundAttachments } from "./DiscordAttachmentSupport";
import { WhatsAppCustomerTest } from "./WhatsAppCustomerTest";
import { WhatsAppSetupFields } from "./WhatsAppSetupFields";
import { WhatsAppConnectForm, whatsAppPhoneNumberIdValid } from "./WhatsAppConnectForm";

const supported: DiscordInboundAttachments = {
  supported: true,
  retrieval: "ephemeral",
  ordinary_server_attachments_supported: true,
  max_files: 4,
  max_file_bytes: 8 * 1024 * 1024,
  max_total_bytes: 16 * 1024 * 1024,
  retained_up_to_days: 7,
  content_type_behavior: "Content types are checked on receipt.",
  extension_file_handles: false,
} as DiscordInboundAttachments;

describe("DiscordAttachmentSupport (D12.8.13)", () => {
  it("shows the loading copy until capabilities arrive and the error copy when they failed", () => {
    expect(renderToStaticMarkup(<DiscordAttachmentSupport attachments={undefined} capabilitiesError={false} />)).toContain("Loading Discord attachment limits…");
    expect(renderToStaticMarkup(<DiscordAttachmentSupport attachments={undefined} capabilitiesError />)).toContain("Discord attachment support details are unavailable.");
  });

  it("states the Naelao limits in MiB and the retention window", () => {
    const html = renderToStaticMarkup(<DiscordAttachmentSupport attachments={supported} capabilitiesError={false} />);
    expect(html).toContain('aria-label="Discord attachment support"');
    expect(html).toContain("Naelao limit 4 files, 8 MiB each and 16 MiB total · private storage for up to 7 days.");
    expect(html).toContain("Content types are checked on receipt.");
    expect(html).not.toContain("Ordinary server attachments are unavailable.");
  });

  it("adds the unsupported and handler-access caveats only when they apply", () => {
    const text = discordAttachmentSupportCopy({
      ...supported,
      supported: false,
      ordinary_server_attachments_supported: false,
      extension_file_handles: true,
    } as DiscordInboundAttachments).join("");
    expect(text).toContain("Inbound attachments are not supported.");
    expect(text).toContain("Ordinary server attachments are unavailable.");
    expect(text).toContain("image access is limited to one PNG, JPEG or WebP up to 480 KiB");
  });
});

describe("WhatsAppCustomerTest (D12.8.13)", () => {
  const base = { message: "", onMessageChange: () => {}, testBusy: false, actionBusy: false, error: null, result: null, onRun: () => {} };

  it("keeps the no-send disclosure and disables the run button for an empty message", () => {
    const html = renderToStaticMarkup(<WhatsAppCustomerTest {...base} />);
    expect(html).toContain('aria-label="Test WhatsApp customer handler"');
    expect(html).toContain("No provider message is sent");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Run customer simulation<\/button>/);
  });

  it("renders a result as not sent and not saved", () => {
    const html = renderToStaticMarkup(
      <WhatsAppCustomerTest
        {...base}
        message="hi"
        result={{
          handoff: true,
          reply: { text: "Hello there" },
          answer_request: { question: "Where is my order?", attachment_count: 2 },
          staged_session_updates: { note: 1 },
          disclosure: "Isolated run.",
        } as never}
      />,
    );
    expect(html).toContain("Would route to staff review");
    expect(html).toContain("Handler reply · not sent");
    expect(html).toContain("Hello there");
    expect(html).toContain("2 attachment(s) were requested but not read.");
    expect(html).toContain("Session changes · not saved");
    expect(html).toContain("Isolated run.");
  });

  it("shows the busy label while the isolated handler runs", () => {
    expect(renderToStaticMarkup(<WhatsAppCustomerTest {...base} message="x" testBusy />)).toContain("Running isolated handler…");
  });
});

describe("WhatsAppSetupFields (D12.8.13)", () => {
  it("renders the optional Meta direct-send inputs and the voice-note token field", () => {
    const html = renderToStaticMarkup(
      <WhatsAppSetupFields phoneNumberId="" accessToken="" mediaAccessToken="" onPhoneNumberIdChange={() => {}} onAccessTokenChange={() => {}} onMediaAccessTokenChange={() => {}} />,
    );
    expect(html).toContain("Optional: send directly through Meta");
    expect(html).toContain("Meta WhatsApp Business phone-number ID");
    expect(html).toContain("Meta WhatsApp Cloud API access token");
    expect(html).toContain("WhatsApp Cloud API Access Token (for voice notes)");
    expect(html).toContain('type="password"');
  });
});

describe("WhatsAppConnectForm (D12.8.13)", () => {
  it("validates the phone-number ID as 5 to 32 digits", () => {
    expect(whatsAppPhoneNumberIdValid("12345")).toBe(true);
    expect(whatsAppPhoneNumberIdValid(" 1234567890 ")).toBe(true);
    expect(whatsAppPhoneNumberIdValid("1234")).toBe(false);
    expect(whatsAppPhoneNumberIdValid("12a45")).toBe(false);
  });

  it("disables Connect until both the token and a valid phone-number ID are present", () => {
    const empty = renderToStaticMarkup(
      <WhatsAppConnectForm connectionId="conn_1" token="" phoneId="" busy={false} onTokenChange={() => {}} onPhoneIdChange={() => {}} onSubmit={() => {}} />,
    );
    expect(empty).toMatch(/<button[^>]*disabled=""[^>]*>Connect WhatsApp<\/button>/);
    const ready = renderToStaticMarkup(
      <WhatsAppConnectForm connectionId="conn_1" token="tok" phoneId="123456789" busy={false} onTokenChange={() => {}} onPhoneIdChange={() => {}} onSubmit={() => {}} />,
    );
    expect(ready).not.toMatch(/<button[^>]*disabled=""[^>]*>Connect WhatsApp<\/button>/);
    expect(ready).toContain('aria-label="Meta system-user token for conn_1"');
  });
});
