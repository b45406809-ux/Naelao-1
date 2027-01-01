"use client";

// 11.G12: who changed what in this Space. Shown inside Activity to owners and admins.

import { t } from "@/lib/i18n/screens/people";
import * as React from "react";
import { roleAtLeast } from "@/lib/roles";
import { withOlder } from "../../live";
import type { SessionCredentials } from "@/lib/api";
import { auditSentence, exportAuditLog, listAuditLog, type AuditCategory, type AuditEvent } from "@/lib/api/audit";
import { saveFile } from "../reach/common";
import { dateLocale } from "@/lib/i18n/translator";
import type { IconName } from "../../icons";
import { Button, Failed, Field, Input, Loading, Note, Row, Rows, SearchField, Select, useFeedback, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { useNames } from "../people/parts";
import { useSessionIfAny } from "../../shell/SessionContext";
import { t as chatText } from "@/lib/i18n/screens/chat";
import { setReplayTarget } from "../replay-target";
import { clock, dayOf, shortDate } from "./format";
import { Blank, IconFace } from "./parts";

const KINDS = [["all", "people.audit.everything"], ["membership", "people.audit.people"], ["permissions", "people.audit.permissions"], ["approvals", "people.audit.approvals"], ["jobs", "people.audit.schedules"], ["billing", "people.audit.billing"], ["actions", "people.audit.actions"]] as const;
const ICON: Record<AuditCategory, IconName> = { membership: "people", permissions: "shield", approvals: "check", jobs: "clock", billing: "chart", actions: "bot" };

type Paged = { paged?: boolean };
export function AuditLog({ spaceId, session }: { spaceId: string; session: SessionCredentials }) {
  const { botById, space } = useShell();
  const { say } = useFeedback();
  const { person } = useNames({ spaceId, session });
  const tools = useSessionIfAny();
  const replay = (event: AuditEvent) => {
    const { chat_id: chatId, run_id: runId } = event.detail;
    if (!tools || typeof chatId !== "string" || typeof runId !== "string") return null;
    return <Button size="small" onClick={() => { setReplayTarget({ spaceId, chatId, runId }); tools.openPanel("replay"); }}>{chatText("chat.replay.open")}</Button>;
  };
  const [kind, setKind] = React.useState<AuditCategory | "all">("all");
  const [busy, setBusy] = React.useState(false);
  const category = kind === "all" ? undefined : kind;
  const [typed, setTyped] = React.useState("");
  const [q, setQ] = React.useState("");
  React.useEffect(() => { const timer = window.setTimeout(() => setQ(typed.trim()), 300); return () => window.clearTimeout(timer); }, [typed]);
  const [fromDay, setFromDay] = React.useState("");
  const [toDay, setToDay] = React.useState("");
  // Whole days in the reader's own time zone.
  const filter = { category, q: q || undefined, from: fromDay ? new Date(`${fromDay}T00:00:00`).toISOString() : undefined,
    to: toDay ? new Date(`${toDay}T23:59:59.999`).toISOString() : undefined };
  const download = async (format: "csv" | "json") => {
    try {
      const file = await exportAuditLog(spaceId, session, format, filter);
      saveFile(new Blob([file.content], { type: format === "csv" ? "text/csv" : "application/json" }), `activity-log.${format}`);
      if (file.truncated) say(t("people.audit.cut", { count: file.count }));
    } catch { say(t("people.audit.exportFailed")); }
  };
  const { data, error, reload, setData } = useLoad(() => listAuditLog(spaceId, session, filter), [spaceId, kind, q, fromDay, toDay], { merge: (shown, fresh) => (shown as Paged).paged ? { ...shown, events: withOlder(fresh.events, shown.events, (event) => event.id) } : fresh });

  const older = async (cursor: string) => {
    setBusy(true);
    try {
      const page = await listAuditLog(spaceId, session, { ...filter, cursor });
      setData((now) => now && now.next_cursor === cursor ? { ...page, events: [...now.events, ...page.events], paged: true } as typeof now : now);
    } catch { say(t("people.audit.olderFailed")); }
    setBusy(false);
  };
  const sub = (event: AuditEvent) => [
    event.actor_id && !["owner", "bot", "system", "template", "space_admin", "builder"].includes(event.actor_id) ? t("people.audit.by", { name: person(event.actor_id) }) : "",
    typeof event.detail.project_id === "string" ? botById(event.detail.project_id)?.name ?? "" : "",
  ].filter(Boolean).join(" · ");

  return (
    <div style={{ marginTop: 12 }}>
      <Select aria-label={t("people.audit.kind")} value={kind} onChange={(event) => setKind(event.target.value as AuditCategory | "all")}>
        {KINDS.map(([value, key]) => <option key={value} value={value}>{t(key)}</option>)}
      </Select>
      <div className="n-stack" style={{ gap: 8, marginTop: 8 }}>
        {roleAtLeast(space?.role, "admin") ? null : <p className="n-grey n-small">{t("people.audit.own")}</p>}
        <SearchField value={typed} onChange={setTyped} placeholder={t("people.audit.search")} />
        <div className="n-line" style={{ flexWrap: "wrap", gap: 8 }}>
          <Field label={t("people.audit.from")}><Input type="date" value={fromDay} onChange={(event) => setFromDay(event.target.value)} /></Field>
          <Field label={t("people.audit.to")}><Input type="date" value={toDay} onChange={(event) => setToDay(event.target.value)} /></Field>
          <Button size="small" tone="line" onClick={() => void download("csv")}>{t("people.audit.csv")}</Button>
          <Button size="small" tone="line" onClick={() => void download("json")}>{t("people.audit.json")}</Button>
        </div>
      </div>
      {error ? <div style={{ marginTop: 14 }}><Failed onRetry={() => void reload()}>{t("people.audit.failed")} {error}</Failed></div>
        : !data ? <div style={{ marginTop: 14 }}><Loading /></div>
          : <>
            {data.unavailable.length ? <Note tone="warn" role="status">{t("people.audit.unavailable")}</Note> : null}
            {(["Today", "Yesterday", "Earlier"] as const).map((day) => { const list = data.events.filter((event) => dayOf(event.at) === day); return list.length ? (
              <Rows key={day} label={t(`people.day.${day}`)}>{list.map((event) => (
                <Row key={`${event.category}:${event.id}`} lead={<IconFace icon={ICON[event.category]} />} title={auditSentence(event, person)} sub={sub(event)}>
                  {replay(event)}
                  <span className="n-grey n-small" style={{ marginInlineEnd: 4 }} title={new Date(event.at).toLocaleString(dateLocale())}>{day === "Earlier" ? shortDate(event.at) : clock(event.at)}</span>
                </Row>))}</Rows>) : null; })}
            {data.events.length ? null : <Blank title={t("people.audit.none")}>{t("people.audit.noneText")}</Blank>}
            {data.next_cursor ? <Button tone="line" busy={busy} onClick={() => void older(data.next_cursor!)}>{t("people.audit.older")}</Button> : null}
          </>}
    </div>
  );
}
