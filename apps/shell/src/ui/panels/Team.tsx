"use client";

import { t } from "@/lib/i18n/screens/panels-b";
import * as React from "react";
import type { Project } from "@/lib/api";
import { relativeTime } from "@/lib/relativeTime";
import { BotTile } from "../avatar";
import { Button, Empty, PanelHead, Pill, Row, Rows, Segment } from "../kit";
import { useShell } from "../shell/ShellData";
import type { PanelProps } from "./registry";
import { BotSettingsView } from "./bots/BotSettingsView";
import { HelperTeam } from "./bots/HelperTeam";
import { SharedSessions } from "./bots/SharedSessions";
import { WorthALook } from "./bots/WorthALook";
import { sessionsThisWeek } from "./bots/logic";
import { useRights } from "./bots/parts";

type Filter = "all" | "mine" | "paused";

export default function Team({ spaceId, session, small }: PanelProps) {
  const { bots, threads, approvals, liveRuns, go, botById } = useShell();
  const { admin } = useRights();
  const [tab, setTab] = React.useState<"bots" | "helpers">("bots");
  const [filter, setFilter] = React.useState<Filter>("all");
  const [openId, setOpenId] = React.useState<string | null>(null);
  const open = botById(openId);
  const botOfSession = new Map(threads.map((thread) => [thread.session_id, thread.project_id]));
  const about = (bot: Project) => {
    const waiting = approvals.filter((item) => item.space_id === spaceId && botOfSession.get(item.session_id) === bot.id).length;
    const run = liveRuns[bot.id], latest = threads.find((thread) => thread.project_id === bot.id);
    const state = bot.bot_paused ? <Pill>{t("panelsB.team.paused")}</Pill> : waiting ? <Pill tone="orange">{t("panelsB.team.needsYou")}</Pill> : run?.running ? <Pill tone="green">{t("panelsB.team.working")}</Pill> : null;
    const doing = run?.running ? run.steps[run.steps.length - 1] ?? t("panelsB.team.working") : latest ? latest.title?.trim() || t("panelsB.team.newSession") : t("panelsB.team.noWork");
    return { state, doing, when: latest && !run?.running ? relativeTime(latest.updated_at) : "", week: sessionsThisWeek(threads, bot.id) };
  };

  if (small) return (
    <><PanelHead title={t("panelsB.team.bots")} />{bots.length === 0 ? <Empty title={t("panelsB.team.noBots")} ><Button tone="line" onClick={() => go("hire")}>{t("panelsB.team.hire")}</Button></Empty>
      : <Rows>{bots.slice(0, 5).map((bot) => <Row key={bot.id} lead={<BotTile id={bot.id} name={bot.name} avatarKey={bot.avatar_key} size={28} />} title={bot.name} sub={about(bot).doing} onOpen={() => go(`bots/${bot.id}`)}>{about(bot).state}</Row>)}</Rows>}</>
  );
  if (open && open.role !== "space") return <BotSettingsView key={open.id} spaceId={spaceId} session={session} bot={open} onBack={() => setOpenId(null)} />;

  const paused = bots.filter((bot) => bot.bot_paused).length, mine = bots.filter((bot) => bot.created_by === session.endUserId).length;
  const filters = [{ value: "all" as const, label: t("panelsB.team.all") }, ...(mine < bots.length ? [{ value: "mine" as const, label: t("panelsB.team.mine") }] : []), ...(paused ? [{ value: "paused" as const, label: t("panelsB.team.pausedCount", { count: paused }) }] : [])];
  const active = filters.some((item) => item.value === filter) ? filter : "all";
  const shown = bots.filter((bot) => active === "all" || (active === "mine" ? bot.created_by === session.endUserId : Boolean(bot.bot_paused)));
  return (
    <div className="n-stack">
      <PanelHead title={t("panelsB.team.bots")}><span className="n-actions"><Segment label={t("panelsB.team.show")} value={tab} options={[{ value: "bots", label: t("panelsB.team.bots") }, { value: "helpers", label: t("panelsB.team.helpers") }]} onChange={setTab} /><Button tone="dark" onClick={() => go("hire")}>{t("panelsB.team.hire")}</Button></span></PanelHead>
      {tab === "helpers" ? <HelperTeam spaceId={spaceId} session={session} /> : <>
        {filters.length > 1 && <span className="n-line">{filters.map((item) => <button key={item.value} type="button" className="n-chip" aria-pressed={active === item.value} onClick={() => setFilter(item.value)}>{item.label}</button>)}</span>}
        {bots.length === 0 ? <Empty title={t("panelsB.team.noBots")}><span>{t("panelsB.team.emptyText")}</span><Button tone="dark" onClick={() => go("hire")}>{t("panelsB.team.hire")}</Button></Empty> : (
          <div className="n-grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(260px, 100%), 1fr))" }}>
            {shown.map((bot) => { const now = about(bot); return (
              <article key={bot.id} className="n-box n-stack" style={{ gap: 12 }}>
                <div className="n-line" style={{ gap: 12, flexWrap: "nowrap" }}>
                  <BotTile id={bot.id} name={bot.name} avatarKey={bot.avatar_key} size={40} />
                  <span style={{ flex: 1, minWidth: 0 }}><strong style={{ fontSize: 15 }}>{bot.name}</strong>{bot.description && <span className="n-small n-grey" style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{bot.description}</span>}</span>
                  {now.state}
                </div>
                <div style={{ minWidth: 0 }}><span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{now.doing}</span><span className="n-small n-grey">{[now.when, now.week ? t("panelsB.team.week", { count: now.week }) : ""].filter(Boolean).join(" · ") || t("panelsB.team.sayHello")}</span></div>
                <span className="n-line"><Button tone="line" onClick={() => go(`bots/${bot.id}`)}>{t("panelsB.team.chat")}</Button><Button tone="line" onClick={() => setOpenId(bot.id)}>{t("panelsB.team.settings")}</Button></span>
              </article>); })}
          </div>
        )}
        <WorthALook spaceId={spaceId} session={session} admin={admin} open={setOpenId} />
        <SharedSessions spaceId={spaceId} session={session} admin={admin} />
      </>}
    </div>
  );
}
