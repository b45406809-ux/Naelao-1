// P30.02: replay steps through the saved record and does nothing else.
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ getAgentRunTrace: vi.fn() }));
vi.mock("@/lib/api", () => api);

import Replay from "./Replay";
import { setReplayTarget } from "./replay-target";

afterEach(cleanup);
const props = { spaceId: "s1", session: { endUserId: "u1" } as never, small: false, rest: [] };

describe("Replay", () => {
  it("shows one step at a time as plain text, reading only the saved record", async () => {
    api.getAgentRunTrace.mockResolvedValue([
      { seq: 0, phase: "run", name: "mail.send", ok: true, output: "sent ![x](https://outside.test/p.png)" },
      { seq: 1, phase: "run", name: "payments.charge", ok: false, detail: "refused by rule" },
    ]);
    const fetched = vi.spyOn(globalThis, "fetch");
    const { container } = render(<Replay {...props} />);
    expect(api.getAgentRunTrace).not.toHaveBeenCalled();
    await act(async () => setReplayTarget({ spaceId: "s1", chatId: "c1", runId: "r1" }));
    await waitFor(() => expect(container.textContent).toContain("Step 1 of 2"));
    expect(container.textContent).toContain("mail.send");
    expect(container.querySelector("img, a")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(container.textContent).toContain("refused by rule");
    expect(api.getAgentRunTrace).toHaveBeenCalledTimes(1);
    expect(fetched).not.toHaveBeenCalled();
  });
});
