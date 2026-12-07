import { describe, expect, it } from "vitest";
import { rehearsalStepCaption, rehearsalStepReason, rehearsalStepTitle } from "./rehearsal-format";

describe("rehearsal step formatting", () => {
  it("captions steps like the board: n · ALONE / ASKS YOU", () => {
    expect(rehearsalStepCaption(0, { mode: "alone" })).toBe("1 · ALONE");
    expect(rehearsalStepCaption(2, { mode: "asks_you" })).toBe("3 · ASKS YOU");
  });
  it("turns action names and questions into readable titles", () => {
    expect(rehearsalStepTitle({ name: "stripe.create_payment", reason: "needs_approval", params: {} })).toBe("Stripe create payment");
    expect(rehearsalStepTitle({ name: "app.addTodo", reason: "app_tool", params: {} })).toBe("Add todo");
    expect(rehearsalStepTitle({ name: "ask", reason: "question", params: { question: "Which date?" } })).toBe("Ask you: Which date?");
    expect(rehearsalStepReason({ reason: "needs_approval" })).toBe("Needs your approval");
  });
});
