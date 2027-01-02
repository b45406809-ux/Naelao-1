import { describe, expect, it } from "vitest";
import { extensionFormRecord, extensionFormsProblem, type ExtensionForm } from "./extension-forms.js";

const form: ExtensionForm = { id: "signup", title: "Join", table: "leads", fields: [
  { name: "email", label: "Email", type: "email", required: true },
  { name: "size", label: "Team size", type: "number" },
  { name: "plan", label: "Plan", type: "choice", options: ["a", "b"] },
  { name: "news", label: "Send news", type: "yes_no" },
] };

describe("extension public forms", () => {
  it("accepts a plain form and refuses bad or secret-collecting ones", () => {
    expect(extensionFormsProblem([form])).toBeNull();
    expect(extensionFormsProblem([])).toBe("invalid_extension_forms");
    expect(extensionFormsProblem([{ ...form, html: "<b>" }])).toBe("invalid_extension_forms");
    expect(extensionFormsProblem([{ ...form, fields: [{ name: "outside_content", label: "x", type: "text" }] }])).toBe("invalid_extension_form_field");
    for (const label of ["Your password", "Card number", "CVV", "API key"])
      expect(extensionFormsProblem([{ ...form, fields: [{ name: "a", label, type: "text" }] }])).toBe("extension_form_asks_for_secret");
    expect(extensionFormsProblem([{ ...form, fields: [{ name: "user_password", label: "Word", type: "text" }] }])).toBe("extension_form_asks_for_secret");
  });

  it("keeps declared fields only and checks each by type", () => {
    const sent = (values: Record<string, string>) => (name: string) => values[name] ?? null;
    expect(extensionFormRecord(form, sent({ email: " a@b.co ", size: "3", plan: "b", extra: "x" })))
      .toEqual({ record: { email: "a@b.co", size: 3, plan: "b", news: false } });
    expect(extensionFormRecord(form, sent({}))).toEqual({ field: "email" });
    expect(extensionFormRecord(form, sent({ email: "nope" }))).toEqual({ field: "email" });
    expect(extensionFormRecord(form, sent({ email: "a@b.co", plan: "c" }))).toEqual({ field: "plan" });
    expect(extensionFormRecord(form, sent({ email: "a@b.co", size: "many" }))).toEqual({ field: "size" });
  });
});
