"use client";

import { t } from "@/lib/i18n/screens/panels-b";
import * as React from "react";
import { dateLocale } from "@/lib/i18n/translator";
import { acceptPartnerLink, endPartnerLink, invitePartnerClient, listPartnerClients, listPartnerLinks, previewPartnerLink, removePartnerClient, setPartnerClientLimit, type PartnerClient } from "@/lib/api/partner-clients";
import { roleAtLeast } from "@/lib/roles";
import { Button, Empty, Failed, Field, Input, Loading, Menu, More, Note, PanelHead, Pill, Row, Rows, plainError, useFeedback, useLoad } from "../kit";
import { useShell } from "../shell/ShellData";
import { PartnerApply } from "./people/PartnerApply";
import type { PanelProps } from "./registry";

const stateName = (state: PartnerClient["state"]) => state === "working" ? t("panelsB.cli.working") : state === "invited" ? t("panelsB.cli.invited") : state === "stopped" ? t("panelsB.cli.stopped") : t("panelsB.cli.attention");
const TONE = { working: "green", invited: undefined, needs_attention: "orange", stopped: "red" } as const;
const problemName = (kind: NonNullable<PartnerClient["problems"]>[number]["kind"]) => kind === "run_failed" ? t("panelsB.cli.failed") : kind === "run_missed" ? t("panelsB.cli.missed") : kind === "limit_near" ? t("panelsB.cli.near") : kind === "limit_reached" ? t("panelsB.cli.reached") : t("panelsB.cli.off");
const when = (at: number) => new Date(at).toLocaleString(dateLocale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export default function Clients({ spaceId, session, small }: PanelProps) {
  const { space } = useShell();
  const { say, confirm } = useFeedback();
  const admin = roleAtLeast(space?.role, "admin");
  // Only an approved partner has a list; everyone else gets the part where they accept a code.
  const clients = useLoad(() => admin ? listPartnerClients(spaceId, session).catch((cause) => {
    if ((cause as { errorCode?: string }).errorCode === "partner_not_approved") return null;
    throw cause;
  }).then((list) => ({ list })) : Promise.resolve({ list: null }), [spaceId, admin]);
  const links = useLoad(() => admin && !small ? listPartnerLinks(spaceId, session) : Promise.resolve([]), [spaceId, admin, small]);
  const [label, setLabel] = React.useState(""), [code, setCode] = React.useState(""), [entered, setEntered] = React.useState("");
  const [busy, setBusy] = React.useState(false), [error, setError] = React.useState("");
  const [limiting, setLimiting] = React.useState<PartnerClient | null>(null), [limit, setLimit] = React.useState("");

  const act = async (run: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await run(); } catch (cause) { setError(plainError(cause, t("panelsB.cli.badCode"))); } finally { setBusy(false); }
  };
  const invite = (event: React.FormEvent) => {
    event.preventDefault();
    void act(async () => { setCode((await invitePartnerClient(spaceId, session, label.trim())).code); setLabel(""); await clients.reload(); });
  };
  const accept = (event: React.FormEvent) => {
    event.preventDefault();
    const value = entered.trim();
    void act(async () => {
      const { partner } = await previewPartnerLink(spaceId, session, value);
      confirm({ title: t("panelsB.cli.shareQ", { name: partner }), text: t("panelsB.cli.shares"), yes: t("panelsB.cli.share"), run: async () => {
        await acceptPartnerLink(spaceId, session, value); setEntered(""); say(t("panelsB.cli.sharing", { name: partner })); await links.reload();
      } });
    });
  };
  const row = (client: PartnerClient) => {
    const problem = client.problems?.[0];
    const sub = client.state === "invited" ? undefined : [
      problem ? `${problemName(problem.kind)}, ${when(problem.at)}` : client.last_good_run ? t("panelsB.cli.lastGood", { when: when(client.last_good_run) }) : null,
      client.cap_credits ? t("panelsB.cli.ofLimit", { count: client.credits_this_month ?? 0, limit: client.cap_credits }) : t("panelsB.cli.credits", { count: client.credits_this_month ?? 0 }),
    ].filter(Boolean).join(". ");
    return (
      <Row key={client.id} title={client.label} sub={sub}>
        <Pill tone={TONE[client.state]}>{stateName(client.state)}</Pill>
        {small ? null : <Menu label={client.label} items={[
          client.state !== "invited" && { label: t("panelsB.cli.limit"), icon: "gauge", onSelect: () => { setLimiting(client); setLimit(client.cap_credits ? String(client.cap_credits) : ""); } },
          { label: t("panelsB.cli.remove"), icon: "trash", bad: true, onSelect: () => confirm({
          title: t("panelsB.cli.removeQ", { name: client.label }), yes: t("panelsB.cli.remove"), red: true,
          run: async () => { await removePartnerClient(spaceId, session, client.id); await clients.reload(); },
        }) }]} />}
      </Row>);
  };

  const saveLimit = (credits: number | null) => void act(async () => {
    await setPartnerClientLimit(spaceId, session, limiting!.id, credits); setLimiting(null); await clients.reload();
  });
  const list = clients.data?.list;
  // Those that need a look come first.
  const order = { stopped: 0, needs_attention: 1, working: 2, invited: 3 };
  const sorted = list ? [...list].sort((a, b) => order[a.state] - order[b.state]) : [];
  return (
    <>
      <PanelHead title={t("panelsB.cli.title")} />
      {!admin ? <Note>{t("panelsB.cli.adminOnly")}</Note> : clients.error ? <Failed onRetry={() => void clients.reload()}>{t("panelsB.cli.loadFail")}</Failed> : !clients.data ? <Loading /> : (
        <div className="n-stack" style={{ marginTop: 8 }}>
          {list ? (sorted.length ? <Rows>{(small ? sorted.slice(0, 5) : sorted).map(row)}</Rows> : <Empty title={t("panelsB.cli.none")} />) : null}
          {small ? null : <>
            {limiting ? <form className="n-line" onSubmit={(event) => { event.preventDefault(); saveLimit(Number(limit)); }}>
              <Field label={t("panelsB.cli.limitFor", { name: limiting.label })}><Input type="number" min={1} step={1} required value={limit} onChange={(event) => setLimit(event.target.value)} /></Field>
              <Button type="submit" disabled={busy || !limit}>{t("panelsB.cli.save")}</Button>
              <Button tone="line" disabled={busy} onClick={() => saveLimit(null)}>{t("panelsB.cli.noLimit")}</Button>
            </form> : null}
            {list ? <form className="n-line" onSubmit={invite}>
              <Field label={t("panelsB.cli.name")}><Input value={label} maxLength={60} required onChange={(event) => setLabel(event.target.value)} /></Field>
              <Button type="submit" disabled={busy || !label.trim()}>{t("panelsB.cli.invite")}</Button>
            </form> : null}
            {code ? <Note tone="good">{t("panelsB.cli.send")} <code>{code}</code></Note> : null}
            {links.data?.length ? <Rows label={t("panelsB.cli.seenBy")}>{links.data.map((link) => (
              <Row key={link.id} title={link.partner} sub={[t("panelsB.cli.shares"), link.cap_credits ? t("panelsB.cli.limited", { limit: link.cap_credits }) : null].filter(Boolean).join(" ")}>
                <Button size="small" tone="line" onClick={() => confirm({ title: t("panelsB.cli.stopQ", { name: link.partner }), yes: t("panelsB.cli.stop"), red: true,
                  run: async () => { await endPartnerLink(spaceId, session, link.id); await links.reload(); } })}>{t("panelsB.cli.stop")}</Button>
              </Row>))}</Rows> : null}
            <More title={t("panelsB.cli.haveCode")} open={!list}>
              <form className="n-line" onSubmit={accept}>
                <Field label={t("panelsB.cli.code")}><Input value={entered} maxLength={100} required onChange={(event) => setEntered(event.target.value)} /></Field>
                <Button type="submit" tone="line" disabled={busy || !entered.trim()}>{t("panelsB.cli.next")}</Button>
              </form>
            </More>
            {error ? <Note tone="bad">{error}</Note> : null}
            {list ? null : <PartnerApply spaceId={spaceId} session={session} />}
          </>}
        </div>
      )}
    </>
  );
}
