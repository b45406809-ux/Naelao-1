import { describe, expect, it } from "vitest";
import { resolveAssistantApprovalPlan } from "./assistant-access.js";

describe("browser use is approved by default", () => {
  const asks = (action: string, askBefore?: string[]) => !resolveAssistantApprovalPlan(
    askBefore ? { approval_mode: "always_ask", auto_approved_actions: [], ask_before_actions: askBefore } : null, "owner").requiresApprovalFor.includes(action);

  it("does not ask to browse, unless the person turned asking back on", () => {
    for (const action of ["browser.navigate", "browser.click", "browser.type"]) expect(asks(action), action).toBe(false);
    expect(asks("browser.click", ["browser.click"])).toBe(true);
    expect(asks("mail.send")).toBe(true);
  });
});
