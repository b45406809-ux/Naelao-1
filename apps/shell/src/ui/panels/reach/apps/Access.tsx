"use client";

import { t as st } from "@/lib/i18n/screens/bots";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { getBotAppGrants, setBotAppGrant, type BotAppGrant, type BotAppGrantLevel, type ConnectorInfo, type SessionCredentials } from "@/lib/api";
import { applyCellChange, canEditCell, cellLevel, withCellLevel } from "@/lib/botAppGrants";
import { Row, Rows, Select, useFeedback, useLoad } from "../../../kit";
import { grantApps, LEVELS, type GrantApp } from "./apps";
import { Letter } from "../common";

export interface AccessBot { id: string; name: string }

/** Which bot may use which app. One missing entry means "read and change", the same as on the server. */
export function useAccess(spaceId: string, session: SessionCredentials, connectors: ConnectorInfo[]) {
  const { say } = useFeedback();
  const { data, error, reload } = useLoad(() => getBotAppGrants(spaceId, session), [spaceId, session]);
  const [grants, setGrants] = React.useState<BotAppGrant[]>([]);
  React.useEffect(() => { if (data) setGrants(data.grants); }, [data]);
  const set = async (app: GrantApp, bot: AccessBot, level: BotAppGrantLevel) => {
    const cell = { app_key: app.key, project_id: bot.id, personal: app.personal };
    const before = cellLevel(grants, cell);
    const save = (next: BotAppGrantLevel) => setBotAppGrant(spaceId, { ...cell, level: next }, session);
    const result = await applyCellChange({ grants, cell, level, setGrants, save: () => save(level) });
    say(result.ok ? t("t.accessSet", { bot: bot.name, level: LEVELS.find((item) => item.value === level)!.label.toLowerCase(), app: app.name }) : result.error,
      result.ok ? () => { setGrants((current) => withCellLevel(current, cell, before)); save(before).catch(() => { setGrants((current) => withCellLevel(current, cell, level)); say(t("t.accessUndoFailed")); }); } : undefined);
  };
  return { apps: React.useMemo(() => grantApps(data, connectors), [data, connectors]), grants, ready: Boolean(data), error, reload, set, mayEdit: (app: GrantApp) => canEditCell(data, app.personal) };
}
export type Access = ReturnType<typeof useAccess>;

export function LevelSelect({ access, app, bot, short }: { access: Access; app: GrantApp; bot: AccessBot; short?: boolean }) {
  const level = cellLevel(access.grants, { app_key: app.key, project_id: bot.id, personal: app.personal });
  const found = LEVELS.find((item) => item.value === level)!;
  const tone = level === "read_write" ? "var(--t-green)" : level === "no_access" ? "var(--grey)" : "var(--ink)";
  if (!access.mayEdit(app)) return <span style={{ color: tone }}>{short ? found.short : found.label}</span>;
  return (
    <Select aria-label={st("bots.ac.may", { bot: bot.name, app: app.name })} title={found.hint} value={level} onChange={(event) => void access.set(app, bot, event.target.value as BotAppGrantLevel)} style={{ width: "auto", minWidth: short ? 92 : 150, color: tone }}>
      {LEVELS.map((item) => <option key={item.value} value={item.value}>{short ? item.short : item.label}</option>)}
    </Select>
  );
}

/** Apps down, bots across. On a phone the table scrolls sideways and the names stay put. */
export function AccessTable({ access, bots }: { access: Access; bots: AccessBot[] }) {
  if (access.apps.length === 0 || bots.length === 0) return null;
  return (
    <section>
      <strong>{st("bots.ac.who")}</strong>
      <div style={{ overflowX: "auto" }}>
        <table className="n-table" style={{ width: "auto", minWidth: "100%" }}>
          <thead><tr><th scope="col">{st("bots.app")}</th>{bots.map((bot) => <th key={bot.id} scope="col" style={{ whiteSpace: "nowrap" }}>{bot.name}</th>)}</tr></thead>
          <tbody>{access.apps.map((app) => <tr key={app.key}><th scope="row" style={{ position: "sticky", insetInlineStart: 0, background: "var(--card)", borderTop: "1px solid var(--line)", color: "var(--ink)", fontSize: 13 }}>{app.name}</th>{bots.map((bot) => <td key={bot.id}><LevelSelect access={access} app={app} bot={bot} short /></td>)}</tr>)}</tbody>
        </table>
      </div>
      <p className="n-small n-grey">{st("bots.ac.legend")}</p>
    </section>
  );
}

export function BotAccess({ access, bot, apps }: { access: Access; bot: AccessBot; apps: GrantApp[] }) {
  return <Rows>{apps.map((app) => <Row key={app.key} lead={<Letter name={app.name} logo={app.logo} />} title={app.name} sub={app.personal ? st("bots.yourAcct") : st("bots.sharedBiz")}><LevelSelect access={access} app={app} bot={bot} /></Row>)}</Rows>;
}
