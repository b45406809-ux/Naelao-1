"use client";

import { t } from "@/lib/i18n/translator";
import { t as st } from "@/lib/i18n/screens/machines";
import * as React from "react";
import type { SessionCredentials } from "@/lib/api";
import { ACCOUNTS_PER_PROFILE } from "@naelao/billing-core";
import { getSpaceComputer, saveSpaceComputer, type SpaceComputerSettingsDto } from "@/lib/plan-api";
import { violationLines } from "@/lib/plan-format";
import { Failed, Loading, More, Note, Row, Rows, Segment, Select, Switch, plainError, useFeedback, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { allowedProfiles, botsAtOnceLimit, isProfile, counted, sizeName, type ComputerLimits } from "./machines";
import { useCanManage } from "./shared";

type Settings = Required<SpaceComputerSettingsDto>;

/** The one computer the Space's bots share, each with its own account on it, and the bots that have one to themselves. */
export function SpaceComputer({ spaceId, session }: { spaceId: string; session: SessionCredentials }) {
  const { plan, bots } = useShell();
  const { say } = useFeedback();
  const canManage = useCanManage();
  const [busy, setBusy] = React.useState(false);
  const [problems, setProblems] = React.useState<string[]>([]);
  const { data, error, reload, setData } = useLoad(async (): Promise<Settings> => {
    const saved = await getSpaceComputer(spaceId, session);
    return { profile: isProfile(saved.profile) ? saved.profile : "standard-1", accounts: saved.accounts ?? 1, dedicatedProjects: saved.dedicatedProjects ?? [] };
  }, [spaceId, session]);
  if (!data) return error ? <Failed onRetry={() => void reload()}>{error}</Failed> : <Loading />;
  const capacity = plan?.plan?.capacity;
  const limits: ComputerLimits = { maxProfile: isProfile(capacity?.sandboxProfile) ? capacity.sandboxProfile : "standard-4", accounts: capacity?.computerAccounts ?? (capacity ? 1 : 64), dedicated: capacity?.dedicatedComputers ?? (capacity ? 0 : 500) };
  const size = isProfile(data.profile) ? data.profile : "standard-1";
  const sizes = allowedProfiles(limits), most = botsAtOnceLimit(limits, size), own = data.dedicatedProjects;
  const fixed = !canManage || busy;

  const save = async (next: Settings, undo?: Settings) => {
    setBusy(true); setProblems([]); setData(next);
    try {
      const result = await saveSpaceComputer(spaceId, session, next);
      if (result.status === "saved") say(t("t.saved"), undo ? () => void save(undo) : undefined);
      else { setData(data); setProblems(violationLines({ violations: result.violations, upgradeTo: result.upgradeTo })); }
    } catch (cause) { setData(data); setProblems([plainError(cause)]); } finally { setBusy(false); }
  };
  const set = (patch: Partial<Settings>) => void save({ ...data, ...patch }, data);
  return (
    <div className="n-stack">
      <Rows>
        <Row title={st("machines.size")} sub={limits.maxProfile !== "standard-4" ? st("machines.biggerPlan", { text: st("machines.roomFor", { bots: counted("machines.botCount", ACCOUNTS_PER_PROFILE[size]) }) }) : st("machines.roomFor", { bots: counted("machines.botCount", ACCOUNTS_PER_PROFILE[size]) })}>
          {fixed || sizes.length === 1 ? <span>{sizeName(size)}</span> : sizes.length > 3 ? <Select aria-label={st("machines.computerSize")} value={size} onChange={(event) => { const profile = event.target.value; if (isProfile(profile)) set({ profile, accounts: Math.min(data.accounts, botsAtOnceLimit(limits, profile)) }); }}>{sizes.map((item) => <option key={item} value={item}>{sizeName(item)}</option>)}</Select>
            : <Segment label={st("machines.computerSize")} value={size} options={sizes.map((item) => ({ value: item, label: sizeName(item) }))} onChange={(profile) => set({ profile, accounts: Math.min(data.accounts, botsAtOnceLimit(limits, profile)) })} />}
        </Row>
        <Row title={st("machines.sameTime")} sub={st("machines.nextWaits")}>
          {fixed || most === 1 ? <span>{counted("machines.botCount", data.accounts)}</span> : <Select aria-label={st("machines.botsWorking")} value={data.accounts} onChange={(event) => set({ accounts: Number(event.target.value) })}>{Array.from({ length: Math.max(most, data.accounts) }, (_, index) => <option key={index} value={index + 1} disabled={index + 1 > most}>{counted("machines.botCount", index + 1)}</option>)}</Select>}
        </Row>
      </Rows>
      {problems.map((line) => <Note key={line} tone="bad">{line}</Note>)}
      <More title={st("machines.ownComputerCount", { count: own.length })}>
        {limits.dedicated === 0 && <span className="n-grey">{st("machines.planShares")}</span>}
        {(limits.dedicated > 0 || own.length > 0) && <Rows>{bots.map((bot) => { const on = own.includes(bot.id); return (
          <Row key={bot.id} title={bot.name} sub={on ? st("machines.hasItsOwn") : st("machines.shares")}><Switch label={st("machines.hasOwnSwitch", { name: bot.name })} on={on} disabled={fixed || (!on && own.length >= limits.dedicated)} onChange={(value) => set({ dedicatedProjects: value ? [...own, bot.id] : own.filter((id) => id !== bot.id) })} /></Row>); })}</Rows>}
        {limits.dedicated > 0 && <span className="n-small n-grey">{st("machines.usedOf", { used: own.length, total: limits.dedicated })}</span>}
      </More>
      <span className="n-small n-grey">{st("machines.eachBotOwn")}{!canManage && ` ${st("machines.ownersChangeThese")}`}</span>
    </div>
  );
}
