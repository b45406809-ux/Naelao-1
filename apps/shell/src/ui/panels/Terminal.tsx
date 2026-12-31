"use client";

import { dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import { getAgentRunTrace } from "@/lib/api";
import { TerminalBlock } from "../chat/Steps";
import { Button, Empty, Loading, Note, PanelHead, Row, Rows, Segment } from "../kit";
import { useEngine, useSession } from "../shell/SessionContext";
import { commandsIn, reportedUsage, words, type Command } from "./machines/machines";
import { useBotWire } from "./machines/wire";
import type { PanelProps } from "./registry";

const RUNS = 8;

/** What bots typed in this chat and what came back, newest first. */
export default function Terminal({ spaceId, session, bot, small }: PanelProps) {
  const engine = useEngine();
  const { draft } = useSession();
  const { lines } = useBotWire(spaceId, session, bot);
  const [tab, setTab] = React.useState<"commands" | "numbers">("commands");
  const [runs, setRuns] = React.useState(RUNS);
  const [saved, setSaved] = React.useState<Record<string, Command[] | "failed">>({});
  const chat = engine.chatSessionId;
  const all = [...new Set(engine.messages.flatMap((message) => message.role !== "user" && message.metadata?.run_id ? [message.metadata.run_id] : []))].reverse();
  const ids = all.slice(0, runs);
  const wanted = ids.filter((id) => !saved[id]).join(",");
  const asked = React.useRef(new Set<string>());
  React.useEffect(() => {
    if (!chat) return;
    for (const id of wanted ? wanted.split(",") : []) {
      if (asked.current.has(id)) continue;
      asked.current.add(id);
      void getAgentRunTrace(spaceId, chat, id, session).then((steps) => setSaved((now) => ({ ...now, [id]: commandsIn(steps, id) })), () => setSaved((now) => ({ ...now, [id]: "failed" })));
    }
  }, [wanted, chat, spaceId, session]);
  const running = engine.isLoading ? commandsIn(engine.liveActivity, "now", true) : [];
  const done = ids.flatMap((id) => { const list = saved[id]; return Array.isArray(list) ? [...list].reverse() : []; });
  const failed = ids.filter((id) => saved[id] === "failed");
  const list = [...[...running].reverse(), ...done];
  const retry = () => { failed.forEach((id) => asked.current.delete(id)); setSaved((now) => Object.fromEntries(Object.entries(now).filter(([, value]) => value !== "failed"))); };
  return (
    <div className="n-stack">
      <PanelHead title="Terminal">{!small && <Segment label="Show" value={tab} onChange={setTab} options={[{ value: "commands", label: "Commands" }, { value: "numbers", label: "This session" }]} />}</PanelHead>
      {tab === "numbers" && !small ? <Numbers /> : <>
        {failed.length > 0 && <Note tone="warn"><span className="n-line">Some earlier commands did not load.<Button size="small" tone="line" onClick={retry}>Try again</Button></span></Note>}
        {lines.length > 0 && <TerminalBlock output={lines.join("\n")} active />}
        {list.length === 0 && lines.length === 0 && (wanted ? <Loading /> : <Empty title="No commands yet"><span>When a bot runs something on its computer in this session, you see it here.</span>{!small && <Button tone="line" onClick={() => draft("Run ")}>Ask for one</Button>}</Empty>)}
        {(small ? list.slice(0, 3) : list).map((item) => <TerminalBlock key={item.key} command={item.command} output={item.output} failed={item.failed} active={item.active} />)}
        {!small && all.length > ids.length && <span><Button tone="line" onClick={() => setRuns((now) => now + RUNS)}>Show earlier</Button></span>}
      </>}
    </div>
  );
}

function Numbers() {
  const engine = useEngine();
  const used = reportedUsage(engine.messages, engine.liveActivity);
  const writing = Math.ceil(engine.liveActivity.filter((step) => step.partial).map((step) => step.message ?? step.narration ?? step.output ?? "").join("").length / 3.85);
  const number = (value: React.ReactNode) => <span>{value}</span>;
  return (
    <Rows>
      <Row title="Messages">{number(engine.messages.length.toLocaleString(dateLocale()))}</Row>
      <Row title="Last answer">{number(engine.isLoading ? "Working on it" : engine.lastRun?.status ? words(engine.lastRun.status) : engine.latestPersistedRunId ? "Done" : "None yet")}</Row>
      {writing > 0 && <Row title="Being written now" sub="An estimate">{number(`${writing.toLocaleString(dateLocale())} tokens`)}</Row>}
      <Row title="Read by the model" sub="As the model's provider counted it">{number(used ? `${used.input.toLocaleString(dateLocale())} tokens` : "Not reported")}</Row>
      <Row title="Written by the model">{number(used ? `${used.output.toLocaleString(dateLocale())} tokens` : "Not reported")}</Row>
      {engine.chatSessionId && <Row title="Session number" sub="Support may ask for it"><code className="n-small">{engine.chatSessionId.slice(0, 8)}</code></Row>}
    </Rows>
  );
}
