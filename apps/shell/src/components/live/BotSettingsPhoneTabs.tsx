"use client";

// Phone tabs for Bot settings (MBot board): Overview / Groups / Pay. The page keeps all three
// groups in the DOM (`[data-bot-tab]` wrappers); this control marks the page root with the chosen
// tab and live-mobile.css hides the other two below 900 px. Desktop never shows the control.

import * as React from "react";

const TABS = [
  { key: "overview", label: "Overview" },
  { key: "groups", label: "Groups" },
  { key: "pay", label: "Pay" },
] as const;

export type BotSettingsTab = (typeof TABS)[number]["key"];

export function BotSettingsPhoneTabs({ rootSelector = ".lp-bot-page" }: { rootSelector?: string }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [active, setActive] = React.useState<BotSettingsTab>("overview");
  React.useEffect(() => {
    const root = ref.current?.closest<HTMLElement>(rootSelector);
    if (!root) return;
    root.dataset.phoneTab = active;
    return () => {
      delete root.dataset.phoneTab;
    };
  }, [active, rootSelector]);
  return (
    <div ref={ref} className="lp-bot-phone-tabs" role="tablist" aria-label="Bot settings sections">
      {TABS.map((tab) => (
        <button
          key={tab.key}
          type="button"
          role="tab"
          aria-selected={active === tab.key}
          className={active === tab.key ? "is-active" : undefined}
          onClick={() => setActive(tab.key)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
