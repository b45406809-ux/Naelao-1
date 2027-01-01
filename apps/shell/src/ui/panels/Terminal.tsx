"use client";

import { t } from "@/lib/i18n/screens/panels-b";
import { dateLocale } from "@/lib/i18n/translator";
import * as React from "react";
import { getAgentRunTrace } from "@/lib/api";
import { TerminalBlock } from "../chat/Steps";
import { Button, Empty, Loading, Note, PanelHead, Input, Row, Rows, Segment } from "../kit";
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
  const [typed, setTyped] = React.useState("");
  // A typed command is a message starting "$ ": it runs as written, with this bot's approvals and limits.
  const run = (event: React.FormEvent) => {
    event.preventDefault();
    const command = typed.trim();
    if (!command || engine.isLoading) return;
    setTyped("");
    void engine.send(`$ ${command}`);
  };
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
      <PanelHead title={t("panelsB.term.title")}>{!small && <Segment label={t("panelsB.term.show")} value={tab} onChange={setTab} options={[{ value: "commands", label: t("panelsB.term.commands") }, { value: "numbers", label: t("panelsB.term.thisSession") }]} />}</PanelHead>
      {tab === "numbers" && !small ? <Numbers /> : <>
        {failed.length > 0 && <Note tone="warn"><span className="n-line">{t("panelsB.term.earlierFail")}<Button size="small" tone="line" onClick={retry}>{t("panelsB.term.tryAgain")}</Button></span></Note>}
        {lines.length > 0 && <TerminalBlock output={lines.join("\n")} active />}
        {list.length === 0 && lines.length === 0 && (wanted ? <Loading /> : <Empty title={t("panelsB.term.none")}><span>{t("panelsB.term.noneText")}</span>{!small && <Button tone="line" onClick={() => draft("Run ")}>{t("panelsB.term.ask")}</Button>}</Empty>)}
        {!small && bot && <form className="n-line" onSubmit={run}><Input aria-label={t("panelsB.term.type")} placeholder={t("panelsB.term.type")} value={typed} onChange={(event) => setTyped(event.target.value)} autoCapitalize="off" autoCorrect="off" spellCheck={false} style={{ flex: 1, fontFamily: "monospace" }} /><Button tone="dark" type="submit" disabled={engine.isLoading || !typed.trim()}>{t("panelsB.term.run")}</Button></form>}
        {(small ? list.slice(0, 3) : list).map((item) => <React.Fragment key={item.key}><TerminalBlock command={item.command} output={item.output} failed={item.failed} active={item.active} />{item.output?.includes('"actual_tier":6') && <span className="n-grey n-small">{t("panelsB.term.cloud")}</span>}</React.Fragment>)}
        {!small && all.length > ids.length && <span><Button tone="line" onClick={() => setRuns((now) => now + RUNS)}>{t("panelsB.term.earlier")}</Button></span>}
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
      <Row title={t("panelsB.term.messages")}>{number(engine.messages.length.toLocaleString(dateLocale()))}</Row>
      <Row title={t("panelsB.term.lastAnswer")}>{number(engine.isLoading ? t("panelsB.term.working") : engine.lastRun?.status ? words(engine.lastRun.status) : engine.latestPersistedRunId ? t("panelsB.term.done") : t("panelsB.term.none_yet"))}</Row>
      {writing > 0 && <Row title={t("panelsB.term.writing")} sub={t("panelsB.term.estimate")}>{number(t("panelsB.term.tokens", { count: writing.toLocaleString(dateLocale()) }))}</Row>}
      <Row title={t("panelsB.term.read")} sub={t("panelsB.term.readSub")}>{number(used ? t("panelsB.term.tokens", { count: used.input.toLocaleString(dateLocale()) }) : t("panelsB.term.notReported"))}</Row>
      <Row title={t("panelsB.term.written")}>{number(used ? t("panelsB.term.tokens", { count: used.output.toLocaleString(dateLocale()) }) : t("panelsB.term.notReported"))}</Row>
      {engine.chatSessionId && <Row title={t("panelsB.term.sessionNo")} sub={t("panelsB.term.support")}><code className="n-small">{engine.chatSessionId.slice(0, 8)}</code></Row>}
    </Rows>
  );
}
