"use client";

import { getExtensionChanges, setExtensionChangeAllowance, type ExtensionChanges as Changes } from "@/lib/api";
import { Note, Row, Rows, Select, useFeedback, useLoad } from "../../kit";
import { useAct, type Scope } from "../bots/parts";
import { t as st } from "@/lib/i18n/screens/content";

const CHOICES = [1, 5, 10, 25, 100];
/** "GMAIL_SEND_EMAIL" of the app "gmail" reads "Gmail: send email". */
const plain = (app: string, action: string) => `${app.charAt(0).toUpperCase()}${app.slice(1)}: ${action.toLowerCase().replace(`${app.toLowerCase()}_`, "").replaceAll("_", " ")}`;

/** What an add-on may send or change. Each time waits in Approvals unless someone here allows a number a day. */
export function ExtensionChanges({ spaceId, session, botId, installId }: Scope & { botId: string; installId: string }) {
  const { say, confirm } = useFeedback();
  const { busy, error, act } = useAct();
  // A host without this answers "not found": there is nothing to show then.
  const { data, reload } = useLoad(() => getExtensionChanges(spaceId, botId, installId, session).catch((): Changes => ({ actions: [], recent: [] })), [spaceId, session, botId, installId]);
  if (!data?.actions.length) return null;
  const save = async (item: Changes["actions"][number], perDay: number) => {
    await setExtensionChangeAllowance(spaceId, botId, installId, item.entry_id, item.action, perDay, session); await reload(); say(st("content.changes.saved"));
  };
  // Asking less needs a yes; asking more takes effect at once.
  const choose = (item: Changes["actions"][number], perDay: number) => perDay > item.per_day
    ? confirm({ title: st("content.changes.allowTitle"), text: st("content.changes.allowText", { action: plain(item.app, item.action), count: perDay }), yes: st("content.changes.allow"), run: () => save(item, perDay) })
    : void act(item.action, () => save(item, perDay));
  return <Rows label={st("content.changes.title")}>
    {data.actions.map((item) => <Row key={`${item.entry_id}.${item.action}`} title={plain(item.app, item.action)} sub={item.purpose}>
      <Select aria-label={plain(item.app, item.action)} style={{ width: "auto" }} value={item.per_day} disabled={Boolean(busy)} onChange={(event) => choose(item, Number(event.target.value))}>
        <option value={0}>{st("content.changes.ask")}</option>
        {[...new Set([...CHOICES, item.per_day])].filter(Boolean).sort((a, b) => a - b).map((count) => <option key={count} value={count}>{st("content.changes.perDay", { count })}</option>)}
      </Select>
    </Row>)}
    {data.recent.slice(0, 5).map((item) => <Row key={item.request_id} title={item.summary} sub={st(`content.changes.${item.status}`)} />)}
    {error && <Note tone="bad">{error}</Note>}
  </Rows>;
}
