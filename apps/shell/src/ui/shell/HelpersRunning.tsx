"use client";

import * as React from "react";
import { listSubAgents } from "@/lib/api";
import { t } from "@/lib/i18n/screens/shell";
import type { useChatEngine } from "../chat/useChatEngine";
import { Button, Ring } from "../kit";
import { canStop } from "../panels/bots/logic";
import { useShell } from "./ShellData";

/** Says when workers are busy on this chat and opens their tree. Asks only while a reply or a worker is running. */
export function HelpersRunning({ engine, onWatch }: { engine: ReturnType<typeof useChatEngine>; onWatch: () => void }) {
  const { spaceId, session } = useShell();
  const sessionId = engine.chatSessionId, agentId = engine.agents.selected, replying = engine.isLoading;
  const [seen, setSeen] = React.useState<{ sessionId: string; count: number }>();
  const count = seen && seen.sessionId === sessionId ? seen.count : 0;
  const active = replying || count > 0;
  React.useEffect(() => {
    if (!sessionId) return;
    let stale = false;
    const look = () => listSubAgents(spaceId, session, "", { sessionId, ...(agentId ? { agentId } : {}) })
      .then((all) => { if (!stale) setSeen({ sessionId, count: all.filter((one) => canStop(one.status)).length }); }).catch(() => {});
    void look();
    const timer = active ? window.setInterval(look, 4000) : 0;
    return () => { stale = true; window.clearInterval(timer); };
  }, [spaceId, session, sessionId, agentId, active]);
  if (!count) return null;
  return (
    <div className="n-soft" style={{ margin: "0 8px 8px" }} role="status">
      <Ring state="running" />
      <span style={{ flex: 1 }}>{t("shell.session.helpers", { count })}</span>
      <Button size="small" tone="line" onClick={onWatch}>{t("shell.session.watch")}</Button>
    </div>
  );
}
