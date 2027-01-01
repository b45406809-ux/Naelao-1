"use client";

import { t } from "@/lib/i18n/translator";
import { t as st } from "@/lib/i18n/screens/machines";
import * as React from "react";
import type { Project } from "@/lib/api";
import { roleAtLeast } from "@/lib/roles";
import { useShell } from "../../shell/ShellData";
import { Button, Select, useFeedback } from "../../kit";

export const useCanManage = () => roleAtLeast(useShell().space?.role, "admin");

/** One bot's panel shows that bot. In the Space bot's session the person picks whose things to see. */
export function useBotScope(bot: Project | undefined, fallback: "space" | "first" = "space"): { scoped: Project | undefined; picker: React.ReactNode } {
  const { bots, spaceBot } = useShell();
  const [picked, setPicked] = React.useState("");
  if (bot && bot.role !== "space") return { scoped: bot, picker: null };
  const all = spaceBot ? [spaceBot, ...bots] : bots;
  const scoped = all.find((item) => item.id === picked) ?? (fallback === "first" ? bots[0] : undefined) ?? all[0];
  return { scoped, picker: all.length > 1 && scoped ? <span style={{ width: "min(240px, 100%)" }}><BotSelect label={st("machines.whose")} value={scoped.id} onChange={setPicked} /></span> : null };
}
export function BotSelect({ label, value, onChange, disabled }: { label: string; value: string; onChange: (id: string) => void; disabled?: boolean }) {
  const { bots, spaceBot } = useShell();
  return <Select aria-label={label} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>{spaceBot && <option value={spaceBot.id}>{st("machines.spaceBot")}</option>}{bots.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select>;
}

export function CopyBox({ text, label }: { text: string; label: string }) {
  const { say } = useFeedback();
  return (
    <div className="n-soft" style={{ flexWrap: "wrap" }}>
      <code aria-label={label} style={{ flex: "1 1 220px", minWidth: 0, font: "12px/1.6 ui-monospace, Menlo, monospace", overflowWrap: "anywhere" }}>{text}</code>
      <Button size="small" tone="line" onClick={() => void navigator.clipboard.writeText(text).then(() => say(t("t.copied")), () => say(t("t.copyBlocked")))}>{st("machines.copy")}</Button>
    </div>
  );
}

/** Runs `work` now and every `ms` while the page is on screen. */
export function useEvery(ms: number, work: () => void, on = true) {
  const ref = React.useRef(work);
  ref.current = work;
  React.useEffect(() => {
    if (!on) return;
    const timer = window.setInterval(() => { if (document.visibilityState !== "hidden") ref.current(); }, ms);
    return () => window.clearInterval(timer);
  }, [ms, on]);
}
export function useNow(ms = 15_000): number {
  const [now, setNow] = React.useState(() => Date.now());
  useEvery(ms, () => setNow(Date.now()));
  return now;
}

/** A closed section that loads what is in it only when it is opened. */
export function Later({ title, children }: { title: React.ReactNode; children: React.ReactNode }) {
  const [seen, setSeen] = React.useState(false);
  return <details className="n-details" onToggle={(event) => { if (event.currentTarget.open) setSeen(true); }}><summary>{title}</summary>{seen && <div className="n-stack" style={{ paddingBottom: 16 }}>{children}</div>}</details>;
}
