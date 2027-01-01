// @vitest-environment jsdom
// J3.3: every model can be found; a locked one says which plan has it; the plan's default is marked.
import * as React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { planModelCatalog } from "@naelao/billing-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Catalog } from "./Model";

afterEach(cleanup);
const choices = planModelCatalog("free");
const extra = (name: string, usd: number | null, tools = true) => ({ model: `openrouter/qa/${name}`, id: `qa/${name}`, name, contextLength: 1000, inUsdPer1M: usd, outUsdPer1M: usd, tools, inputModalities: ["text"], createdAt: 1 });
const models = [extra("cheap-extra", 0.5), extra("mid-extra", 3), extra("huge-extra", 40), extra("no-price", null), extra("no-tools", 0.1, false)];
const draw = (props: Partial<React.ComponentProps<typeof Catalog>> = {}) => {
  const onPick = vi.fn(), onPlans = vi.fn();
  render(<Catalog choices={choices} models={models} tier="free" forBot={false} stale={false} missing={false} selected="" onPick={onPick} onPlans={onPlans} {...props} />);
  return { onPick, onPlans };
};
const find = (text: string) => { fireEvent.change(screen.getByRole("searchbox"), { target: { value: text } }); };
const row = (name: string) => screen.getByRole("button", { name: new RegExp(name) }).closest<HTMLElement>(".n-row")!;
const open = (name: string) => fireEvent.click(screen.getByRole("button", { name: new RegExp(name) }));

describe("Model picker catalog", () => {
  it("marks the plan's default model and no other", () => {
    draw();
    const marked = screen.getAllByText("Default");
    expect(marked).toHaveLength(1);
    expect(marked[0]!.closest(".n-row")!.textContent).toContain(choices.find((one) => one.isDefault)!.label);
  });

  it("names the lowest plan that has a locked model, not just the next one up", () => {
    const { onPick, onPlans } = draw();
    find("extra");
    expect(within(row("cheap-extra")).getByText("On the Growth plan and up")).toBeTruthy();
    expect(within(row("mid-extra")).getByText("On the Business plan and up")).toBeTruthy();
    expect(within(row("huge-extra")).getByText("On the Enterprise plan and up")).toBeTruthy();
    open("mid-extra");
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "See plans" }));
    expect(onPlans).toHaveBeenCalled();
  });

  it("does not call a model with no price or no tools a plan lock", () => {
    draw();
    find("no-");
    expect(screen.queryByText(/plan and up/)).toBeNull();
  });

  it("picks an allowed extra for a chat, but tells a bot's owner that bots use the listed models", () => {
    const chat = draw({ tier: "growth" });
    find("cheap-extra");
    open("cheap-extra");
    expect(chat.onPick).toHaveBeenCalledWith("openrouter/qa/cheap-extra");
    cleanup();
    const bot = draw({ tier: "growth", forBot: true });
    find("cheap-extra");
    open("cheap-extra");
    expect(bot.onPick).not.toHaveBeenCalled();
    expect(screen.getByText(/Bots use the models listed in your plan/)).toBeTruthy();
  });
});
