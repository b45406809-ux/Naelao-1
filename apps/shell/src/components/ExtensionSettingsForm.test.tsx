import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BlueprintSetupField } from "@naelao/agent-sdk";
import { ExtensionSettingsFields, settingsSaveBody } from "./ExtensionSettingsForm";

(globalThis as { React?: typeof React }).React = React;

const fields = [
  { id: "style", type: "text", label: "Speaking style", required: false, defaultValue: "warm", maxLength: 40 },
  { id: "loud", type: "boolean", label: "Speak loudly", defaultValue: false },
  { id: "speed", type: "number", label: "Speed", required: true, minimum: 1, maximum: 3, integer: true },
  { id: "voice", type: "select", label: "Voice", required: false, options: [{ value: "a", label: "Ada" }] },
  { id: "volume", type: "number", label: "Volume", required: false, visibleWhen: { fieldId: "loud", equals: true } },
] as unknown as BlueprintSetupField[];
const html = (values: Record<string, string | number | boolean>, disabled = false) =>
  renderToStaticMarkup(<ExtensionSettingsFields fields={fields} values={values} locale="en" disabled={disabled} onChange={() => {}} />);

describe("D17.8.8 extension settings form", () => {
  it("shows saved values, falls back to defaults and hides fields whose condition is not met", () => {
    const empty = html({});
    expect(empty).toContain('value="warm"');
    expect(empty).toContain('maxLength="40"');
    expect(empty).toContain("Choose later");
    expect(empty).not.toContain("Volume");
    const saved = html({ style: "calm and brief", loud: true, speed: 2 });
    expect(saved).toContain('value="calm and brief"');
    expect(saved).toContain('checked=""');
    expect(saved).toContain('value="2"');
    expect(saved).toContain("Volume");
  });

  it("disables every input for someone who may not configure", () => {
    expect(html({}, true).match(/disabled=""/g)).toHaveLength(4);
  });

  it("sends a draft for owner-published settings and the settings themselves otherwise", () => {
    expect(settingsSaveBody(false, { style: "calm" }, 3, 7)).toEqual({ settings: { style: "calm" }, revision: 3 });
    expect(settingsSaveBody(true, { style: "calm" }, 3, 7)).toEqual({ action: "save_draft", settings: { style: "calm" }, draft_revision: 7, base_active_revision: 3 });
  });
});
