"use client";

// 11.G12: who changed what in this Space. Shown inside Activity to owners and admins.

import * as React from "react";
import type { SessionCredentials } from "@/lib/api";
import { auditSentence, listAuditLog, type AuditCategory, type AuditEvent } from "@/lib/api/audit";
import type { IconName } from "../../icons";
import { Button, Failed, Loading, Note, Row, Rows, Select, useFeedback, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { useNames } from "../people/parts";
import { clock, dayOf, shortDate } from "./format";
import { Blank, IconFace } from "./parts";

const KINDS: ReadonlyArray<[AuditCategory | "all", string]> = [["all", "Everything"], ["membership", "People"], ["permissions", "Permissions"], ["approvals", "Approvals"], ["jobs", "Schedules"], ["billing", "Billing"]];
const ICON: Record<AuditCategory, IconName> = { membership: "people", permissions: "shield", approvals: "check", jobs: "clock", billing: "chart" };

export function AuditLog({ spaceId, session }: { spaceId: string; session: SessionCredentials }) {
  const { botById } = useShell();
  const { say } = useFeedback();
  const { person } = useNames({ spaceId, session });
  const [kind, setKind] = React.useState<AuditCategory | "all">("all");
  const [busy, setBusy] = React.useState(false);
  const category = kind === "all" ? undefined : kind;
  const { data, error, reload, setData } = useLoad(() => listAuditLog(spaceId, session, { category }), [spaceId, kind]);

  const older = async (cursor: string) => {
    setBusy(true);
    try {
      const page = await listAuditLog(spaceId, session, { category, cursor });
      setData((now) => now && now.next_cursor === cursor ? { ...page, events: [...now.events, ...page.events] } : now);
    } catch { say("Older entries did not load. Try again."); }
    setBusy(false);
  };
  const sub = (event: AuditEvent) => [
    event.actor_id && !["owner", "bot", "system", "template", "space_admin", "builder"].includes(event.actor_id) ? `by ${person(event.actor_id)}` : "",
    typeof event.detail.project_id === "string" ? botById(event.detail.project_id)?.name ?? "" : "",
  ].filter(Boolean).join(" · ");

  return (
    <div style={{ marginTop: 12 }}>
      <Select aria-label="Kind of entry" value={kind} onChange={(event) => setKind(event.target.value as AuditCategory | "all")}>
        {KINDS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </Select>
      {error ? <div style={{ marginTop: 14 }}><Failed onRetry={() => void reload()}>The log did not load. {error}</Failed></div>
        : !data ? <div style={{ marginTop: 14 }}><Loading /></div>
          : <>
            {data.unavailable.length ? <Note tone="warn" role="status">Approvals are missing right now. Try again later.</Note> : null}
            {(["Today", "Yesterday", "Earlier"] as const).map((day) => { const list = data.events.filter((event) => dayOf(event.at) === day); return list.length ? (
              <Rows key={day} label={day}>{list.map((event) => (
                <Row key={`${event.category}:${event.id}`} lead={<IconFace icon={ICON[event.category]} />} title={auditSentence(event, person)} sub={sub(event)}>
                  <span className="n-grey n-small" style={{ marginInlineEnd: 4 }} title={new Date(event.at).toLocaleString()}>{day === "Earlier" ? shortDate(event.at) : clock(event.at)}</span>
                </Row>))}</Rows>) : null; })}
            {data.events.length ? null : <Blank title="Nothing recorded yet">Changes to people, permissions, approvals, schedules and billing are listed here.</Blank>}
            {data.next_cursor ? <Button tone="line" busy={busy} onClick={() => void older(data.next_cursor!)}>Show older</Button> : null}
          </>}
    </div>
  );
}
