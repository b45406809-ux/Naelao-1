"use client";

import type { MessageKey } from "@/lib/i18n/catalog";
import { t } from "@/lib/i18n/translator";
import * as React from "react";
import { apiFetch, type PendingApproval } from "@/lib/api";
import { Button, Failed, Loading, PanelHead, Pill, Row, Rows, SearchField, Segment, useIsPhone, useLoad } from "../kit";
import { useShell } from "../shell/ShellData";
import type { PanelProps } from "./registry";
import { ago, count, dayOf, shortDate, timeOf } from "./work/format";
import { NeverAsk } from "./work/Policy";
import { Blank, Face, SoftLine, SoftLines, useAsker, useDecide } from "./work/parts";
import { RequestDetail } from "./work/Request";
import { askHint, askKind, askTitle, newestFirst, oldestFirst, outcomeOf, type Ask } from "./work/requests";

type Tab = "waiting" | "never" | "decided";
const DAY = { Today: "appr.today", Yesterday: "appr.yesterday", Earlier: "appr.earlier" } as const;
const TABS: ReadonlyArray<{ value: Tab; label: MessageKey }> = [{ value: "waiting", label: "appr.tabWaiting" }, { value: "never", label: "appr.tabNever" }, { value: "decided", label: "appr.tabDecided" }];

export default function Approvals({ spaceId, session, small, rest }: PanelProps) {
  const { approvals, spaces, go } = useShell();
  const asker = useAsker();
  const phone = useIsPhone();
  const [tab, setTab] = React.useState<Tab>(TABS.find((item) => item.value === rest[0])?.value ?? "waiting");
  const [picked, setPicked] = React.useState<string | null>(TABS.some((item) => item.value === rest[0]) ? null : rest[0] ?? null);
  const [query, setQuery] = React.useState("");
  const [shown, setShown] = React.useState(30);
  const history = useLoad(async () => {
    if (small) return { items: [], missed: [] };
    const lists = await Promise.allSettled(spaces.map(async (space) => ((await apiFetch<{ approvals?: PendingApproval[] }>(`/v1/spaces/${space.id}/sessions/inbox/approvals?state=decided`, { session })).approvals ?? []).map((item): Ask => ({ ...item, space_id: space.id, space_name: space.name }))));
    if (lists.length && lists.every((list) => list.status === "rejected")) throw (lists[0] as PromiseRejectedResult).reason;
    return { items: lists.flatMap((list) => list.status === "fulfilled" ? list.value.filter((item) => item.status !== "pending") : []).sort(newestFirst), missed: spaces.filter((_, index) => lists[index]?.status === "rejected").map((space) => space.name) };
  }, [small, spaces.map((space) => space.id).join(",")]);
  const { reload } = history;
  const decide = useDecide(React.useCallback(() => void reload(), [reload]));
  const waiting = (approvals as Ask[]).filter((item) => !decide.gone.has(item.id)).sort((a, b) => Number(b.space_id === spaceId) - Number(a.space_id === spaceId) || oldestFirst(a, b));

  if (small) return (
    <><PanelHead title={t("appr.title")} /><SoftLines>
      {waiting.slice(0, 4).map((item) => <SoftLine key={item.id} end={asker(item).name} onOpen={() => go(`approvals/${item.id}`)}>{askTitle(item)}</SoftLine>)}
      {waiting.length > 4 ? <SoftLine onOpen={() => go("approvals")}>{t("appr.more", { count: waiting.length - 4 })}</SoftLine> : null}
      {waiting.length ? null : <span className="n-grey">{t("appr.nothingWaits")}</span>}
    </SoftLines></>);

  const selected = waiting.find((item) => item.id === picked) ?? (phone ? undefined : waiting[0]);
  const words = query.trim().toLowerCase();
  const decided = (history.data?.items ?? []).filter((item) => !words || [askTitle(item), askHint(item), askKind(item), item.space_name, asker(item).name, asker(item).place, item.reject_reason ?? "", item.answer ?? ""].join(" ").toLowerCase().includes(words));
  const month = new Date(); month.setDate(1); month.setHours(0, 0, 0, 0);
  const thisMonth = (history.data?.items ?? []).filter((item) => timeOf(item.resolved_at ?? item.created_at) >= month.getTime()).length;

  return (
    <>
      <PanelHead title={t("appr.title")}><Segment label={t("appr.which")} value={tab} onChange={(next) => { setTab(next); setPicked(null); }} options={TABS.map((item) => ({ value: item.value, label: t(item.label) }))} /></PanelHead>

      {tab === "waiting" && (!waiting.length ? <Blank title={t("appr.nothingTitle")} action={<Button tone="line" onClick={() => setTab("never")}>{t("appr.alone")}</Button>}>{t("appr.stopsHere")}</Blank>
        : <div style={{ display: "flex", flexWrap: "wrap", gap: "18px 24px", marginTop: 12, flex: 1 }}>
          <div style={{ flex: "1 1 200px", maxWidth: phone ? undefined : 260, margin: "0 -10px", minWidth: 0 }}>
            {waiting.map((item) => { const who = asker(item), on = item.id === selected?.id; return (
              <React.Fragment key={item.id}>
                <button type="button" aria-pressed={on} onClick={() => setPicked(on && phone ? null : item.id)} style={{ width: "100%", display: "flex", alignItems: "center", gap: 10, padding: 10, border: 0, borderRadius: 16, textAlign: "start", background: on ? "var(--soft)" : "none" }}>
                  <Face bot={who.bot} name={who.name} />
                  <span style={{ minWidth: 0, flex: 1 }}><strong style={{ display: "block", overflowWrap: "anywhere" }}>{who.place || askTitle(item)}</strong><span className="n-row-sub">{who.here ? "" : `${item.space_name} · `}{askKind(item)}</span></span>
                </button>
                {phone && on ? <div style={{ padding: "10px 10px 18px" }}><RequestDetail item={item} decide={decide} /></div> : null}
              </React.Fragment>); })}
          </div>
          {!phone && selected ? <div style={{ flex: "3 1 300px", minWidth: 0, display: "flex" }}><RequestDetail key={selected.id} item={selected} decide={decide} /></div> : null}
        </div>)}

      {tab === "never" && <NeverAsk spaceId={spaceId} session={session} />}

      {tab === "decided" && (history.error ? <div style={{ marginTop: 14 }}><Failed onRetry={() => void reload()}>{t("appr.notLoaded", { error: String(history.error) })}</Failed></div> : !history.data ? <div style={{ marginTop: 18 }}><Loading /></div>
        : !history.data.items.length ? <Blank title={t("appr.noneYet")}>{t("appr.kept")}</Blank>
          : <div className="n-stack" style={{ marginTop: 12 }}>
            <SearchField value={query} onChange={setQuery} placeholder={t("appr.search")} />
            <span className="n-grey n-small">{t("appr.thisMonth", { count: thisMonth })}{history.data.missed.length ? `. ${t("appr.didNotLoad", { names: history.data.missed.join(", ") })}` : ""}</span>
            {(Object.keys(DAY) as Array<keyof typeof DAY>).map((day) => { const items = decided.slice(0, shown).filter((item) => dayOf(item.resolved_at ?? item.created_at) === day); return items.length ? (
              <Rows key={day} label={t(DAY[day])}>{items.map((item) => { const who = asker(item), result = outcomeOf(item), on = picked === item.id, when = item.resolved_at ?? item.created_at; return (
                <div key={item.id}>
                  <Row lead={<Face bot={who.bot} name={who.name} />} title={askTitle(item)} sub={[askHint(item), who.name, day === "Earlier" ? shortDate(when) : ago(when)].filter(Boolean).join(" · ")} onOpen={() => setPicked(on ? null : item.id)}><Pill tone={result.tone}>{result.label}</Pill></Row>
                  {on ? <div style={{ padding: "2px 0 16px 40px" }}><RequestDetail plain item={item} decide={decide} /></div> : null}
                </div>); })}</Rows>) : null; })}
            {decided.length ? null : <span className="n-grey">{t("appr.noMatch", { query: query.trim() })}</span>}
            {decided.length > shown ? <Button tone="line" style={{ alignSelf: "flex-start" }} onClick={() => setShown(shown + 50)}>{t("appr.showMore")}</Button> : null}
          </div>)}
    </>
  );
}
