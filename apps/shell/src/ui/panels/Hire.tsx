"use client";

import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { createBotProject, setProjectAvatar, updateProject } from "@/lib/api";
import { BotTile } from "../avatar";
import { Button, Field, Input, More, Note, PanelHead, TextArea, useFeedback } from "../kit";
import { useSession } from "../shell/SessionContext";
import { useShell } from "../shell/ShellData";
import type { PanelProps } from "./registry";
import { Starters } from "./work/setup";
import { AvatarPicker, NumberRow, useAct } from "./bots/parts";

const IDEAS = [
  { name: "Tess", job: "Answer booking requests and offer two times." },
  { name: "Nori", job: "Send invoices and remind clients who are late." },
  { name: "Pip", job: "Answer reviews and ask happy clients for one." },
];

export default function Hire({ spaceId, session, small }: PanelProps) {
  const { go, bots } = useShell();
  const { draft } = useSession();
  const { say } = useFeedback();
  const { busy, error, act } = useAct();
  const [name, setName] = React.useState("");
  const [job, setJob] = React.useState("");
  const [avatar, setAvatar] = React.useState<string | null>(null);
  const [cap, setCap] = React.useState(0);
  const who = name.trim();
  const taken = bots.some((bot) => bot.name.trim().toLowerCase() === who.toLowerCase());
  const hire = () => void act("hire", async () => {
    // createBotProject also tells the sidebar about the new bot.
    const bot = await createBotProject(spaceId, session, who, job.trim() || undefined);
    // The bot exists now, so a refused extra is a note, not a failure that would invite hiring it twice.
    const [picture, limit] = await Promise.allSettled([avatar ? setProjectAvatar(spaceId, bot.id, avatar, session) : null, cap ? updateProject(spaceId, bot.id, session, { daily_spend_cap_credits: cap }) : null]);
    const missed = [picture.status === "rejected" && "picture", limit.status === "rejected" && "credit limit"].filter(Boolean).join(" and ");
    say(missed ? t("t.hiredMissed", { who, missed }) : t("t.hired", { who }));
    go(`bots/${bot.id}`);
  });
  if (small) return <><PanelHead title="Hire a bot" /><p style={{ margin: "8px 0 12px" }} className="n-grey">Give it a name and a job. It gets its own chats, files and memory.</p><span><Button tone="line" onClick={() => go("hire")}>Start</Button></span></>;
  return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); if (who && !taken) hire(); }}>
      <PanelHead title={who || "Hire a bot"}><span className="n-actions"><Button type="submit" tone="dark" busy={Boolean(busy)} disabled={!who || taken}>{who ? `Hire ${who}` : "Hire"}</Button></span></PanelHead>
      {!name && !job && <Starters more />}
      <div className="n-line" style={{ gap: 14, flexWrap: "nowrap", alignItems: "flex-end" }}>
        <BotTile id={who || "new-bot"} name={who || "?"} avatarKey={avatar} size={44} />
        <div style={{ flex: 1, minWidth: 0 }}><Field label="Name"><Input value={name} maxLength={120} placeholder="Tess" onChange={(event) => setName(event.target.value)} /></Field></div>
      </div>
      {taken && <Note tone="warn">You already have a bot called {who}. Pick another name.</Note>}
      <Field label="Job" hint="One or two sentences are enough. You can change this later."><TextArea rows={4} value={job} maxLength={2000} placeholder="Handle new booking requests and confirm them within the hour." style={{ padding: "10px 14px", lineHeight: 1.5 }} onChange={(event) => setJob(event.target.value)} /></Field>
      {!name && !job && <span className="n-line">{IDEAS.map((idea) => <button key={idea.name} type="button" className="n-chip" onClick={() => { setName(idea.name); setJob(idea.job); }}>{idea.job}</button>)}</span>}
      {error && <Note tone="bad">{error}</Note>}
      <div>
        <More title="Picture"><AvatarPicker id={who || "new-bot"} name={who} value={avatar} onPick={setAvatar} /></More>
        <More title="Credit limit"><NumberRow title="Credits a day" unit="credits" sub="At the limit it stops and tells you" value={cap} onSave={setCap} /></More>
      </div>
      <p className="n-small n-grey">It starts with no apps, and it asks before anything risky. <button type="button" className="n-link" onClick={() => draft("I need a bot that ")}>Talk it through first</button></p>
    </form>
  );
}
