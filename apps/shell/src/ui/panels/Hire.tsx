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
import { t as st } from "@/lib/i18n/screens/panels-a";

const IDEAS = [
  { name: "Tess", job: "panelsA.hire.tessJob" },
  { name: "Nori", job: "panelsA.hire.noriJob" },
  { name: "Pip", job: "panelsA.hire.pipJob" },
] as const;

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
    const missed = [picture.status === "rejected" && st("panelsA.hire.picture"), limit.status === "rejected" && st("panelsA.hire.limit")].filter(Boolean).join(st("panelsA.and"));
    say(missed ? t("t.hiredMissed", { who, missed }) : t("t.hired", { who }));
    go(`bots/${bot.id}`);
  });
  if (small) return <><PanelHead title={st("panelsA.hire.title")} /><p style={{ margin: "8px 0 12px" }} className="n-grey">{st("panelsA.hire.intro")}</p><span><Button tone="line" onClick={() => go("hire")}>{st("panelsA.hire.start")}</Button></span></>;
  return (
    <form className="n-stack" onSubmit={(event) => { event.preventDefault(); if (who && !taken) hire(); }}>
      <PanelHead title={who || st("panelsA.hire.title")}><span className="n-actions"><Button type="submit" tone="dark" busy={Boolean(busy)} disabled={!who || taken}>{who ? st("panelsA.hire.hireName", { name: who }) : st("panelsA.hire.hire")}</Button></span></PanelHead>
      {!name && !job && <Starters more />}
      <div className="n-line" style={{ gap: 14, flexWrap: "nowrap", alignItems: "flex-end" }}>
        <BotTile id={who || "new-bot"} name={who || "?"} avatarKey={avatar} size={44} />
        <div style={{ flex: 1, minWidth: 0 }}><Field label={st("panelsA.name")}><Input value={name} maxLength={120} placeholder="Tess" onChange={(event) => setName(event.target.value)} /></Field></div>
      </div>
      {taken && <Note tone="warn">{st("panelsA.hire.taken", { name: who })}</Note>}
      <Field label={st("panelsA.hire.job")} hint={st("panelsA.hire.jobHint")}><TextArea rows={4} value={job} maxLength={2000} placeholder={st("panelsA.hire.jobExample")} style={{ padding: "10px 14px", lineHeight: 1.5 }} onChange={(event) => setJob(event.target.value)} /></Field>
      {!name && !job && <span className="n-line">{IDEAS.map((idea) => <button key={idea.name} type="button" className="n-chip" onClick={() => { setName(idea.name); setJob(st(idea.job)); }}>{st(idea.job)}</button>)}</span>}
      {error && <Note tone="bad">{error}</Note>}
      <div>
        <More title={st("panelsA.hire.pictureTitle")}><AvatarPicker id={who || "new-bot"} name={who} value={avatar} onPick={setAvatar} /></More>
        <More title={st("panelsA.hire.limitTitle")}><NumberRow title={st("panelsA.hire.perDay")} unit={st("panelsA.creditsWord")} sub={st("panelsA.hire.limitSub")} value={cap} onSave={setCap} /></More>
      </div>
      <p className="n-small n-grey">{st("panelsA.hire.noApps")} <button type="button" className="n-link" onClick={() => draft("I need a bot that ")}>{st("panelsA.hire.talk")}</button></p>
    </form>
  );
}
