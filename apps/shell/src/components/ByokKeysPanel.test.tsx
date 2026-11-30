import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OpenRouterKeyToggle } from "./ByokKeysPanel";
import { userFacingErrorMessage } from "@/lib/user-facing-errors";

const render = (props: Partial<React.ComponentProps<typeof OpenRouterKeyToggle>>) =>
  renderToStaticMarkup(<OpenRouterKeyToggle enabled={false} hasKey={false} canEdit busy={false} onChange={() => undefined} {...props} />);

describe("OpenRouterKeyToggle", () => {
  it("is off by default and explains that plan models use Naelao's connection", () => {
    const html = render({});
    expect(html).toContain("Use my own OpenRouter key (BYOK)");
    expect(html).not.toContain("checked");
    expect(html).toContain("included models run on Naelao");
    expect(html).not.toContain('role="alert"');
  });
  it("when on without a key prompts to add one", () => {
    const html = render({ enabled: true, hasKey: false });
    expect(html).toContain("checked");
    expect(html).toContain('role="alert"');
    expect(html).toContain("Add your OpenRouter key below");
  });
  it("when on with a key shows the no-platform-charge note and no prompt", () => {
    const html = render({ enabled: true, hasKey: true });
    expect(html).toContain("Nothing is charged to your plan credits");
    expect(html).not.toContain('role="alert"');
  });
  it("is read-only for non-admins", () => {
    expect(render({ canEdit: false })).toContain("disabled");
  });
});

describe("OpenRouter payer refusals in chat", () => {
  it("never tells people to add a provider key for a plan model", () => {
    expect(userFacingErrorMessage("no llm credentials configured: set NAELAO_AIG_TOKEN")).not.toMatch(/add a provider key/i);
    expect(userFacingErrorMessage("", "byok_key_required")).toMatch(/own OpenRouter key/);
    expect(userFacingErrorMessage("", "byok_toggle_requires_key")).toMatch(/turn that setting off/);
    expect(userFacingErrorMessage("", "platform_key_unavailable")).toMatch(/temporarily unavailable/);
  });
});
