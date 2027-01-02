"use client";

// The start page: one box to say what you need, what is waiting on you, and where you left off.

import { t, dateLocale } from "@/lib/i18n/translator";
import { t as st } from "@/lib/i18n/screens/shell";
import * as React from "react";
import { relativeTime } from "@/lib/relativeTime";
import { botAccent, BotTile, LetterAvatar, LogoTile } from "../avatar";
import { humanAction } from "../chat/human-action";
import { composing, touchKeyboard } from "../chat/cards";
import { useDictation } from "../chat/voice";
import { Icon } from "../icons";
import { IconButton, useDismiss, useFeedback, useIsPhone } from "../kit";
import { Starters } from "../panels/work/setup";
import { ConfirmEmail } from "./NoSpace";
import { onePerSchedule, opening, sessionName, threadPath } from "./session-common";
import { useShell } from "./ShellData";

export function NewSession() {
  const shell = useShell();
  const { spaceId, session, bots, spaceBot, botById, threads, approvals, liveRuns, firstName, go } = shell;
  const phone = useIsPhone();
  const { say } = useFeedback();
  const [text, setText] = React.useState("");
  const [files, setFiles] = React.useState<File[]>([]);
  const [botId, setBotId] = React.useState<string | null>(null);
  const [picking, setPicking] = React.useState(false);
  const [clock, setClock] = React.useState<Date | null>(null);
  const picker = React.useRef<HTMLSpanElement>(null);
  const fileInput = React.useRef<HTMLInputElement>(null);
  useDismiss(picking, () => setPicking(false), picker);
  React.useEffect(() => { setClock(new Date()); const timer = window.setInterval(() => setClock(new Date()), 30_000); return () => window.clearInterval(timer); }, []);
  React.useEffect(() => { document.title = st("shell.newSession"); }, []);
  const dictation = useDictation({ spaceId, session, onText: (words) => setText((now) => `${now.trim()}${now.trim() ? " " : ""}${words}`), onNotice: say });
  const chosen = botById(botId) ?? spaceBot;
  const isSpace = chosen?.role === "space";
  const start = () => {
    if (!chosen || (!text.trim() && !files.length)) return;
    opening.set(chosen.id, { text: text.trim(), ...(files.length ? { files } : {}) });
    go(isSpace ? "tickets/new" : `bots/${chosen.id}/new`);
  };
  const working = bots.filter((bot) => liveRuns[bot.id]?.running).length;
  const hour = clock?.getHours() ?? 9;
  const hello = hour < 5 ? "shell.new.hello.late" : hour < 12 ? "shell.new.hello.morning" : hour < 18 ? "shell.new.hello.afternoon" : "shell.new.hello.evening";
  // Panels compare firstName with "there", so it is worded here, on screen only.
  const greeted = firstName === "there" ? st("shell.there") : firstName;
  const recent = onePerSchedule(threads).filter((item) => item.project_id && botById(item.project_id)).slice(0, 4);
  const need = approvals.slice(0, 3);
  return (
    <div className="n-new">
      <div className="n-new-top">{phone && <IconButton icon="back" label={st("shell.back")} onClick={() => go("")} style={{ marginInlineEnd: "auto" }} />}
        {clock && <span className="n-pill plain"><Icon name="clock" size={13} />{clock.toLocaleDateString(dateLocale(), { weekday: "short", day: "numeric", month: "short" })} · {clock.toLocaleTimeString(dateLocale(), { hour: "2-digit", minute: "2-digit" })}</span>}
        <span className="n-pill plain"><i style={{ background: working ? "#3DAE6A" : "var(--faint)" }} />{st("shell.new.working", { count: working })}</span></div>
      <ConfirmEmail className="n-new-verify" />
      {bots.length === 0 && <Starters />}
      <h1>{st(hello, { name: greeted })}</h1>
      <p className="n-new-sub">{approvals.length ? st("shell.new.needYou", { count: approvals.length }) : st(bots.length ? "shell.new.quiet" : "shell.new.first")}</p>
      <form className="n-new-ask home-view" onSubmit={(event) => { event.preventDefault(); start(); }}>
        <textarea autoFocus={!phone} className="msg-input" rows={2} value={text} onChange={(event) => setText(event.target.value)} aria-label={st("shell.new.ask")} placeholder={st(dictation.state === "recording" ? "shell.new.listening" : dictation.state === "writing" ? "shell.new.writing" : "shell.new.ask")}
          onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !composing(event) && !touchKeyboard()) { event.preventDefault(); start(); } }}
          onPaste={(event) => { const pasted = Array.from(event.clipboardData.files); if (pasted.length) { event.preventDefault(); setFiles((now) => [...now, ...pasted].slice(0, 6)); } }} />
        {files.length > 0 && <span className="n-line">{files.map((file, index) => <span key={`${file.name}-${index}`} className="n-chip"><Icon name="file" size={14} />{file.name}<IconButton small icon="close" iconSize={12} label={st("shell.remove", { name: file.name })} onClick={() => setFiles((now) => now.filter((_, at) => at !== index))} /></span>)}</span>}
        <div className="n-line">
          <input ref={fileInput} type="file" multiple hidden onChange={(event) => { const next = Array.from(event.target.files ?? []); event.target.value = ""; if (files.length + next.length > 6) say(t("t.sixFiles")); setFiles((now) => [...now, ...next].slice(0, 6)); }} />
          <IconButton icon="plus" label={st("shell.new.attach")} style={{ border: "1px solid var(--rule)", width: 40, height: 40 }} onClick={() => fileInput.current?.click()} />
          <span ref={picker} style={{ position: "relative" }}>
            <button type="button" className="n-chip soft" aria-haspopup="listbox" aria-expanded={picking} onClick={() => setPicking((value) => !value)} style={chosen && !isSpace ? { background: `rgba(var(--c-${botAccent(chosen.id, chosen.avatar_key).name}), .1)` } : undefined}>
              {chosen ? isSpace ? <LogoTile size={18} /> : <LetterAvatar name={chosen.name} color={botAccent(chosen.id, chosen.avatar_key).hex} size={18} /> : null}{chosen ? isSpace ? st("shell.spaceBot") : chosen.name : st("shell.new.pickBot")}<Icon name="chevronDown" size={12} /></button>
            {picking && <div className="n-menu" role="listbox" aria-label={st("shell.new.who")} style={{ insetInlineStart: 0, top: "calc(100% + 6px)", maxHeight: 320, overflowY: "auto" }}>
              {[...(spaceBot ? [spaceBot] : []), ...bots].map((bot) => <button key={bot.id} type="button" role="option" aria-selected={bot.id === chosen?.id} onClick={() => { setBotId(bot.id); setPicking(false); }}><BotTile id={bot.id} name={bot.name} avatarKey={bot.avatar_key} space={bot.role === "space"} size={22} /><span className="n-nav-text" style={{ flex: 1 }}><strong>{bot.role === "space" ? st("shell.spaceBot") : bot.name}</strong><span>{bot.role === "space" ? st("shell.new.picks") : bot.description || st("shell.bot")}</span></span>{bot.id === chosen?.id && <Icon name="check" size={14} />}</button>)}
              <button type="button" onClick={() => go("agents/new")}><Icon name="plus" />{st("shell.hireABot")}</button></div>}
          </span>
          <span className="n-chip soft"><Icon name="shield" size={14} />{st("shell.new.asksFirst")}</span>
          <IconButton className="n-push" icon={dictation.state === "recording" ? "stop" : "mic"} label={st(dictation.state === "recording" ? "shell.new.stopVoice" : "shell.new.speak")} aria-pressed={dictation.state === "recording"} disabled={dictation.state === "writing"} onClick={dictation.toggle} />
          <button type="submit" className="n-icon dark send-btn" aria-label={st("shell.send")} style={{ width: 44, height: 44 }} disabled={!chosen || (!text.trim() && !files.length)}><Icon name="send" size={18} /></button>
        </div>
      </form>
      {need.length > 0 && <section><span className="n-caps">{st("shell.new.needsYou", { count: approvals.length })}</span><div className="n-new-need">{need.map((item) => {
        const thread = threads.find((other) => other.session_id === item.session_id);
        const bot = botById(thread?.project_id);
        const color = bot && bot.role !== "space" ? botAccent(bot.id, bot.avatar_key).name : "slate";
        const who = bot ? bot.role === "space" ? st("shell.spaceBot") : bot.name : item.space_name;
        return <button key={item.id} type="button" style={{ "--rgb": `var(--c-${color})` } as React.CSSProperties} onClick={() => { if (item.space_id !== spaceId) { shell.switchSpace(item.space_id); return; } go("tickets"); }}>
          <span className="n-line"><LetterAvatar name={who} size={24} color={bot ? botAccent(bot.id, bot.avatar_key).hex : undefined} /><strong>{who}</strong><span className="n-caps n-push" style={{ color: "rgb(var(--rgb))" }}>{st(item.kind === "question" ? "shell.new.question" : "shell.new.approval")}</span></span>
          <span className="n-new-q">{item.kind === "question" ? item.question ?? st("shell.new.needsAnswer") : st("shell.new.wantsTo", { action: humanAction(item.tool_name) })}</span><strong style={{ color: "rgb(var(--rgb))" }}>{st("shell.new.decide")}</strong></button>;
      })}</div></section>}
      {recent.length > 0 && <section><span className="n-caps">{st("shell.new.resume")}</span><div className="n-new-recent">{recent.map((item) => { const bot = botById(item.project_id)!; const who = bot.role === "space" ? st("shell.spaceBot") : bot.name; return <button key={item.id} type="button" onClick={() => go(threadPath(item, spaceBot?.id))}><BotTile id={bot.id} name={who} avatarKey={bot.avatar_key} space={bot.role === "space"} size={28} /><span className="n-nav-text" style={{ flex: 1 }}><strong style={{ fontSize: 13 }}>{sessionName(item)}</strong><span>{who} · {relativeTime(item.updated_at)}</span></span><Icon name="next" size={14} /></button>; })}</div></section>}
    </div>);
}
