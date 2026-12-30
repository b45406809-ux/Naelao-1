"use client";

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
    const state = bot.bot_paused ? <Pill>Paused</Pill> : waiting ? <Pill tone="orange">Needs you</Pill> : run?.running ? <Pill tone="green">Working</Pill> : null;
    const doing = run?.running ? run.steps[run.steps.length - 1] ?? "Working" : latest ? latest.title?.trim() || "New session" : "No work yet";
    return { state, doing, when: latest && !run?.running ? relativeTime(latest.updated_at) : "", week: sessionsThisWeek(threads, bot.id) };
  };

  if (small) return (
    <><PanelHead title="Bots" />{bots.length === 0 ? <Empty title="No bots yet" ><Button tone="line" onClick={() => go("hire")}>Hire a bot</Button></Empty>
      : <Rows>{bots.slice(0, 5).map((bot) => <Row key={bot.id} lead={<BotTile id={bot.id} name={bot.name} avatarKey={bot.avatar_key} size={28} />} title={bot.name} sub={about(bot).doing} onOpen={() => go(`bots/${bot.id}`)}>{about(bot).state}</Row>)}</Rows>}</>
  );
  if (open && open.role !== "space") return <BotSettingsView key={open.id} spaceId={spaceId} session={session} bot={open} onBack={() => setOpenId(null)} />;

  const paused = bots.filter((bot) => bot.bot_paused).length, mine = bots.filter((bot) => bot.created_by === session.endUserId).length;
  const filters = [{ value: "all" as const, label: "All" }, ...(mine < bots.length ? [{ value: "mine" as const, label: "Mine" }] : []), ...(paused ? [{ value: "paused" as const, label: `Paused ${paused}` }] : [])];
  const active = filters.some((item) => item.value === filter) ? filter : "all";
  const shown = bots.filter((bot) => active === "all" || (active === "mine" ? bot.created_by === session.endUserId : Boolean(bot.bot_paused)));
  return (
    <div className="n-stack">
      <PanelHead title="Bots"><span className="n-actions"><Segment label="Show" value={tab} options={[{ value: "bots", label: "Bots" }, { value: "helpers", label: "Helpers" }]} onChange={setTab} /><Button tone="dark" onClick={() => go("hire")}>Hire a bot</Button></span></PanelHead>
      {tab === "helpers" ? <HelperTeam spaceId={spaceId} session={session} /> : <>
        {filters.length > 1 && <span className="n-line">{filters.map((item) => <button key={item.value} type="button" className="n-chip" aria-pressed={active === item.value} onClick={() => setFilter(item.value)}>{item.label}</button>)}</span>}
        {bots.length === 0 ? <Empty title="No bots yet"><span>Give one a job, like answering new enquiries. It gets its own chats, files and memory.</span><Button tone="dark" onClick={() => go("hire")}>Hire a bot</Button></Empty> : (
          <div className="n-grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(260px, 100%), 1fr))" }}>
            {shown.map((bot) => { const now = about(bot); return (
              <article key={bot.id} className="n-box n-stack" style={{ gap: 12 }}>
                <div className="n-line" style={{ gap: 12, flexWrap: "nowrap" }}>
                  <BotTile id={bot.id} name={bot.name} avatarKey={bot.avatar_key} size={40} />
                  <span style={{ flex: 1, minWidth: 0 }}><strong style={{ fontSize: 15 }}>{bot.name}</strong>{bot.description && <span className="n-small n-grey" style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{bot.description}</span>}</span>
                  {now.state}
                </div>
                <div style={{ minWidth: 0 }}><span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{now.doing}</span><span className="n-small n-grey">{[now.when, now.week ? `${now.week} ${now.week === 1 ? "session" : "sessions"} this week` : ""].filter(Boolean).join(" · ") || "Say hello to get it started"}</span></div>
                <span className="n-line"><Button tone="line" onClick={() => go(`bots/${bot.id}`)}>Chat</Button><Button tone="line" onClick={() => setOpenId(bot.id)}>Settings</Button></span>
              </article>); })}
          </div>
        )}
        <WorthALook spaceId={spaceId} session={session} admin={admin} open={setOpenId} />
        <SharedSessions spaceId={spaceId} session={session} admin={admin} />
      </>}
    </div>
  );
}
