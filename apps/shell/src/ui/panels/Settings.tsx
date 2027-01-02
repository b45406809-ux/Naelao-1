"use client";

import { t as st } from "@/lib/i18n/screens/panels-b";
import * as React from "react";
import { withOlder } from "../live";
import { LANGUAGE_NAMES, SUPPORTED_LOCALES } from "@/lib/i18n/catalog";
import { t, dateLocale } from "@/lib/i18n/translator";
import { LOCALE_COOKIE, localeCookie } from "@/lib/user-locale";
import { getSpaceDefaultLanguage, setSpaceDefaultLanguage } from "@/lib/space-language";
import { getIncidentAlerts, setIncidentAlerts } from "@/lib/incident-alerts";
import { getChatRetention, getProductUserBillingStatus, listMyProductInbox, markMyProductInboxNotificationRead, setChatRetention, updateMe, type ChatRetentionDays } from "@/lib/api";
import { useProductAuth } from "@/lib/auth-provider";
import { CHAT_RETENTION_OPTIONS } from "@/lib/member-roles";
import { usePresentationProfile } from "@/lib/presentation-profile";
import { canManageSpaceSettings } from "@/lib/roles";
import { Button, Failed, Input, Loading, More, Note, PanelHead, Pill, Row, Rows, Segment, Select, Switch, useFeedback, useLoad } from "../kit";
import { Icon } from "../icons";
import { useShell } from "../shell/ShellData";
import { useThemeMode } from "../theme";
import ImportChats from "./ImportChats";
import { MyData } from "./people/MyData";
import { OwnKeys } from "./people/OwnKeys";
import { PartnerAccess } from "./people/PartnerAccess";
import { Problem, SpaceFace, errorText, statusOf, useAct, type Scope } from "./people/parts";
import { SafeCopies } from "./people/SafeCopies";
import { plainName } from "./people/words";
import type { PanelProps } from "./registry";
import { VoicePrivacyRow } from "./reach/channels/Voice";
import { Alerts } from "./work/Alerts";
import { shortDate } from "./work/format";
import { Limits } from "./work/Limits";
import { SpaceRules } from "./work/Policy";

/** D22.M6.1: owners and admins pick the language new members start in. Hidden until the server has the route. */
function SpaceLanguage() {
  const { spaceId, spaces, session } = useShell();
  const { say } = useFeedback();
  const admin = canManageSpaceSettings(Boolean(spaceId), spaces.find((item) => item.id === spaceId)?.role);
  const saved = useLoad(async () => admin ? getSpaceDefaultLanguage(spaceId, session) : null, [spaceId, admin]);
  if (!saved.data) return null;
  return (
    <Row title={t("lang.spaceDefault")}><Select aria-label={t("lang.spaceDefault")} style={{ width: "auto", maxWidth: 190 }} value={saved.data.default_language ?? ""}
      onChange={(event) => void setSpaceDefaultLanguage(spaceId, session, event.target.value || null).then((next) => { saved.setData(next); say(t("t.saved")); }, () => say(t("t.unchanged")))}>
      <option value="">{t("lang.browser")}</option>{SUPPORTED_LOCALES.map((locale) => <option key={locale} value={locale} lang={locale}>{LANGUAGE_NAMES[locale]}</option>)}</Select></Row>);
}

/** D21.7: a Space admin's switch for status incidents in Activity. */
function IncidentAlerts({ spaceId, session }: Scope) {
  const { say } = useFeedback();
  const [busy, setBusy] = React.useState(false);
  const saved = useLoad(async () => getIncidentAlerts(spaceId, session), [spaceId]);
  if (!saved.data) return null;
  return (
    <Rows><Row title={st("panelsB.set.incidents")} sub={st("panelsB.set.incidentsSub")}><Switch label={st("panelsB.set.incidents")} on={saved.data.subscribed} disabled={busy}
      onChange={(on) => { setBusy(true); void setIncidentAlerts(spaceId, session, on).then((next) => { saved.setData(next); say(t("t.saved")); }, () => say(t("t.unchanged"))).finally(() => setBusy(false)); }} /></Row></Rows>);
}

const TABS = [{ value: "you", word: () => st("panelsB.set.tab.you") }, { value: "alerts", word: () => st("panelsB.set.tab.alerts") }, { value: "ai", word: () => st("panelsB.set.tab.ai") }, { value: "safety", word: () => st("panelsB.set.tab.safety") }, { value: "data", word: () => st("panelsB.set.tab.data") }] as const;
type Tab = (typeof TABS)[number]["value"];
/** Older links name the sections of the former page. */
const OLD: Record<string, Tab | undefined> = { general: "you", billing: "you", notifications: "alerts", autonomy: "safety", privacy: "data", contract: "data" };
const asTab = (value: string | null | undefined): Tab | undefined => TABS.find((item) => item.value === value)?.value ?? (value ? OLD[value] : undefined);
const LANGUAGES = ["en", "ar", "bn", "zh", "cs", "da", "nl", "fi", "fr", "de", "el", "he", "hi", "hu", "id", "it", "ja", "ko", "ms", "nb", "pl", "pt", "pt-BR", "ro", "ru", "es", "sw", "sv", "tl", "th", "tr", "uk", "ur", "vi"];
const languageName = (tag: string) => { try { return new Intl.DisplayNames([dateLocale()], { type: "language" }).of(tag) ?? tag; } catch { return tag; } };

const Look = () => { const { mode, set } = useThemeMode(); return <Row title={st("panelsB.set.appearance")}><Segment label={st("panelsB.set.appearance")} value={mode} onChange={set} options={[{ value: "system", label: st("panelsB.set.system") }, { value: "light", label: st("panelsB.set.light") }, { value: "dark", label: st("panelsB.set.dark") }]} /></Row>; };

export default function Settings({ spaceId, session, small, rest }: PanelProps) {
  const { me, space, go } = useShell();
  const [tab, setTab] = React.useState<Tab>(asTab(rest[0]) ?? "you");
  React.useEffect(() => { const wanted = asTab(rest[0]) ?? asTab(new URLSearchParams(window.location.search).get("section")); if (wanted) setTab(wanted); }, [rest]);
  const edit = canManageSpaceSettings(Boolean(spaceId), space?.role), scope = { spaceId, session };
  if (small) return <><PanelHead title={st("panelsB.set.title")} /><Rows><Look /><Row title={st("panelsB.set.signedInAs")} sub={me?.email ?? st("panelsB.set.yourAccount")} /><Row title={st("panelsB.set.allSettings")} onOpen={() => go("settings")}><Icon name="chevronRight" size={16} /></Row></Rows></>;
  return (
    <>
      <PanelHead title={st("panelsB.set.title")}><Segment label={st("panelsB.set.section")} value={tab} onChange={setTab} options={TABS.filter((item) => spaceId || item.value === "you" || item.value === "data").map((item) => ({ value: item.value, label: item.word() }))} /></PanelHead>
      <div key={spaceId} className="n-stack" style={{ marginTop: 14 }}>
        {tab === "alerts" ? <>{edit ? <IncidentAlerts {...scope} /> : null}<Alerts {...scope} /></> : tab === "ai" ? <Ai {...scope} edit={edit} />
          : tab === "safety" ? <><SpaceRules {...scope} /><More title={st("panelsB.set.limitsDay")}><Limits {...scope} canEdit={edit} /></More><Rows><Row title={st("panelsB.set.waitingYes")} sub={st("panelsB.set.waitingYesSub")} onOpen={() => go("approvals")}><Icon name="chevronRight" size={16} /></Row><Row title={st("panelsB.set.rulesOne")} onOpen={() => go("rules")}><Icon name="chevronRight" size={16} /></Row></Rows></>
            : tab === "data" ? <><Data {...scope} edit={edit} />{spaceId && <More title={st("panelsB.set.import")}><ImportChats {...scope} /></More>}</> : <You {...scope} />}
      </div>
    </>
  );
}

function You({ session }: Scope) {
  const { me, space, manifest, rootId, spaceId, go, href } = useShell();
  const { signOut } = useProductAuth();
  const { busy, error, act } = useAct();
  const uiLanguage = typeof document === "undefined" ? "" : new RegExp(`(?:^|; )${LOCALE_COOKIE}=([a-z]*)`).exec(document.cookie)?.[1] ?? "";
  const detail = usePresentationProfile(), ids = !detail.filters.includes("identifiers");
  const [name, setName] = React.useState<string | null>(null), [saved, setSaved] = React.useState<{ name?: string; language?: string }>({}), [other, setOther] = React.useState<string | null>(null);
  const shown = saved.name ?? me?.display_name ?? "", language = saved.language ?? me?.preferred_language ?? "";
  const setLanguage = (next: string, undo = true) => act("language", async () => { await updateMe(rootId, session, { preferred_language: next || null }); setSaved((now) => ({ ...now, language: next })); setOther(null); }, next ? st("panelsB.set.answerIn", { language: languageName(next) }) : st("panelsB.set.followLang"), undo ? () => void setLanguage(language, false) : undefined);
  return (
    <>
      <Rows>
        {name === null ? <Row title={st("panelsB.set.yourName")} sub={shown || st("panelsB.set.notSet")}><Button size="small" tone="line" onClick={() => setName(shown)}>{st("panelsB.set.change")}</Button></Row>
          : <form className="n-line" style={{ padding: "10px 0" }} onSubmit={(event) => { event.preventDefault(); void act("name", async () => { await updateMe(rootId, session, { display_name: name.trim() }); setSaved((now) => ({ ...now, name: name.trim() })); setName(null); }, st("panelsB.set.nameSaved")); }}><Input autoFocus aria-label={st("panelsB.set.yourName")} maxLength={80} value={name} onChange={(event) => setName(event.target.value)} style={{ flex: "1 1 160px", width: "auto" }} /><Button type="submit" size="big" tone="dark" disabled={!name.trim()} busy={busy === "name"}>{st("panelsB.set.save")}</Button><Button size="big" onClick={() => setName(null)}>{st("panelsB.set.cancel")}</Button></form>}
        <Row title={st("panelsB.set.signedInAs")} sub={me?.email ?? st("panelsB.set.yourAccount")}>{me && !me.email_verified && me.email ? <Button size="small" tone="line" onClick={() => window.location.assign(href("verify-email"))}>{st("panelsB.set.confirmEmail")}</Button> : null}<Button size="small" tone="line" icon="signOut" busy={busy === "out"} onClick={() => void act("out", async () => { await signOut(); window.location.assign("/"); })}>{st("panelsB.set.signOut")}</Button></Row>
        <Row title={st("panelsB.set.botLang")}><Select aria-label={st("panelsB.set.botLang")} style={{ width: "auto", maxWidth: 190 }} value={other !== null ? "other" : language} disabled={busy === "language"} onChange={(event) => event.target.value === "other" ? setOther("") : void setLanguage(event.target.value)}>
          <option value="">{st("panelsB.set.sameAsWrite")}</option>{[...new Set([...LANGUAGES, ...(language ? [language] : [])])].map((tag) => <option key={tag} value={tag}>{languageName(tag)}</option>)}<option value="other">{st("panelsB.set.another")}</option></Select></Row>
        {other !== null ? <form className="n-line" style={{ padding: "10px 0" }} onSubmit={(event) => { event.preventDefault(); void setLanguage(other.trim()); }}><Input autoFocus aria-label={st("panelsB.set.langCode")} placeholder="sw-KE" value={other} onChange={(event) => setOther(event.target.value)} style={{ flex: "1 1 120px", width: "auto" }} /><Button type="submit" size="big" tone="dark" disabled={!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(other.trim())}>{st("panelsB.set.save")}</Button><Button size="big" onClick={() => setOther(null)}>{st("panelsB.set.cancel")}</Button></form> : null}
        <Row title={t("lang.label")} sub={t("lang.partial")}><Select aria-label={t("lang.label")} style={{ width: "auto", maxWidth: 190 }} value={uiLanguage} onChange={(event) => { document.cookie = localeCookie(event.target.value, window.location.protocol === "https:"); window.location.reload(); }}>
          <option value="">{t("lang.browser")}</option>{SUPPORTED_LOCALES.map((locale) => <option key={locale} value={locale} lang={locale}>{LANGUAGE_NAMES[locale]}</option>)}</Select></Row>
        <SpaceLanguage />
        <Look />
      </Rows>
      <Problem>{error}</Problem>
      {space ? <Rows label={st("panelsB.set.thisSpace")}>
        <Row lead={<SpaceFace name={space.name} />} title={space.name} sub={st("panelsB.set.spaceSub")} onOpen={() => go("spaces")}><Icon name="chevronRight" size={16} /></Row>
        {([["members", st("panelsB.set.members"), st("panelsB.set.membersSub")], ["apps", st("panelsB.set.apps"), st("panelsB.set.appsSub")], ["channels", st("panelsB.set.channels"), st("panelsB.set.channelsSub")], ["computers", st("panelsB.set.computers"), st("panelsB.set.computersSub")], ["plan", st("panelsB.set.plan"), st("panelsB.set.planSub")], ["api-keys", st("panelsB.set.apiKeys"), st("panelsB.set.apiKeysSub")]] as const).map(([to, title, sub]) => <Row key={to} title={title} sub={sub} onOpen={() => go(to)}><Icon name="chevronRight" size={16} /></Row>)}
      </Rows> : null}
      <Payments session={session} />
      {spaceId ? <More title={st("panelsB.set.support")}><Rows>
        <Row title={st("panelsB.set.internal")} sub={st("panelsB.set.internalSub")}><Switch label={st("panelsB.set.internal")} on={ids} disabled={detail.loading || busy === "ids"} onChange={(on) => void act("ids", () => detail.saveFilters(on ? detail.filters.filter((item) => item !== "identifiers") : [...detail.filters, "identifiers"]))} /></Row>
        {ids ? <><Row title={st("panelsB.set.spaceNumber")} sub={<span style={{ overflowWrap: "anywhere", userSelect: "all" }}>{spaceId}</span>} />{manifest?.space_type_id ? <Row title={st("panelsB.set.madeFrom")} sub={manifest.space_type_id} /> : null}</> : null}</Rows></More> : null}
    </>
  );
}

const PAID: Record<string, (() => string) | undefined> = { active: () => st("panelsB.set.paid.active"), trialing: () => st("panelsB.set.paid.trial"), past_due: () => st("panelsB.set.paid.late"), unpaid: () => st("panelsB.set.paid.unpaid"), canceled: () => st("panelsB.set.paid.ended"), paused: () => st("panelsB.set.paid.paused"), incomplete: () => st("panelsB.set.paid.incomplete") };
const retentionWords = (value: ChatRetentionDays) => value === 365 ? st("panelsB.set.ret.year") : value === 90 ? st("panelsB.set.ret.90") : value === 30 ? st("panelsB.set.ret.30") : st("panelsB.set.ret.forever");

/** A subscription of the person, apart from the Space's plan. Most people have none, and then nothing shows. */
function Payments({ session }: Pick<Scope, "session">) {
  const { rootId } = useShell();
  const { busy, error, act } = useAct();
  const { data, setData } = useLoad(async () => {
    const [billing, inbox] = await Promise.all([getProductUserBillingStatus(rootId, session).catch(() => null), listMyProductInbox(rootId, session).catch(() => null)]);
    return { billing, notices: inbox?.data ?? [], next: inbox?.next_cursor ?? null, paged: false };
  }, [rootId], { merge: (shown, fresh) => shown.paged ? { ...fresh, notices: withOlder(fresh.notices, shown.notices, (item) => item.id), next: shown.next, paged: true } : fresh });
  const plan = data?.billing?.subscription;
  if (!data || (!plan && !data.notices.length)) return null;
  const sent = data.billing?.notifications ?? [], queued = data.billing?.dispatches.filter((item) => item.status !== "sent").length ?? 0;
  return (
    <Rows label={st("panelsB.set.ownPayments")}>
      {plan ? <Row title={plan.plan_tier ? plainName(plan.plan_tier) : st("panelsB.set.yourSub")} sub={[PAID[plan.status]?.() ?? plainName(plan.status), plan.current_period_end ? st("panelsB.set.periodEnds", { date: shortDate(plan.current_period_end) }) : ""].filter(Boolean).join(", ")} /> : null}
      {data.notices.map((item) => <Row key={item.id} title={item.title} sub={`${item.body} ${shortDate(item.created_at)}`}>{item.status === "unread" ? <Button size="small" busy={busy === item.id} onClick={() => void act(item.id, async () => { await markMyProductInboxNotificationRead(rootId, session, item.id); setData((now) => now && { ...now, notices: now.notices.map((one) => one.id === item.id ? { ...one, status: "read" } : one) }); })}>{st("panelsB.set.markRead")}</Button> : null}</Row>)}
      {data.next ? <div style={{ padding: "8px 0" }}><Button size="small" busy={busy === "older"} onClick={() => void act("older", async () => { const page = await listMyProductInbox(rootId, session, { cursor: data.next! }); setData((now) => now && { ...now, notices: [...now.notices, ...page.data], next: page.next_cursor ?? null, paged: true }); })}>{st("panelsB.set.older")}</Button></div> : null}
      {sent.length || queued ? <p className="n-grey n-small" style={{ padding: "8px 0" }}>{[sent.length ? sent[0]!.provider_outcome === "provider_accepted" ? st("panelsB.set.emailed", { date: shortDate(sent[0]!.last_attempt_at) }) : st("panelsB.set.emailMaybe") : "", queued ? st("panelsB.set.onTheWay", { count: queued }) : ""].filter(Boolean).join(". ")}.</p> : null}
      <Problem>{error}</Problem>
    </Rows>
  );
}

function Ai({ edit, ...scope }: Scope & { edit: boolean }) {
  const { go } = useShell();
  return (
    <>
      <Rows>{([["model", st("panelsB.set.model"), st("panelsB.set.modelSub")], ["channels", st("panelsB.set.voice"), st("panelsB.set.voiceSub")], ["files", st("panelsB.set.scans"), st("panelsB.set.scansSub")], ["memory", st("panelsB.set.words"), st("panelsB.set.wordsSub")]] as const).map(([to, title, sub]) => <Row key={title} title={title} sub={sub} onOpen={() => go(to)}><Icon name="chevronRight" size={16} /></Row>)}<VoicePrivacyRow /></Rows>
      <div><span className="n-label">{st("panelsB.set.ownKey")}</span><OwnKeys {...scope} edit={edit} /></div>
    </>
  );
}

function Data({ spaceId, session, edit }: Scope & { edit: boolean }) {
  const { say, confirm } = useFeedback();
  const [copies, setCopies] = React.useState(false);
  const keep = useLoad(async () => spaceId ? getChatRetention(spaceId, session).then((next) => next.retention_days, (cause: unknown) => { if ([403, 404].includes(statusOf(cause) ?? 0)) return undefined; throw cause; }) : undefined, [spaceId]);
  const write = async (next: ChatRetentionDays) => { try { await setChatRetention(spaceId, next, session); } catch (cause) { throw new Error(errorText(cause)); } keep.setData(next); say(next === null ? t("t.chatsKept") : t("t.chatsKeptFor", { period: retentionWords(next) })); };
  const change = (next: ChatRetentionDays) => {
    const now = keep.data ?? null;
    if (next !== null && (now === null || next < now)) confirm({ title: st("panelsB.set.olderQ", { period: retentionWords(next) }), text: st("panelsB.set.olderText"), yes: st("panelsB.set.deleteOld"), red: true, run: () => write(next) });
    else void write(next).catch((cause: Error) => say(cause.message));
  };
  return (
    <>
      {!spaceId ? null : keep.error ? <Failed onRetry={() => void keep.reload()}>{st("panelsB.set.oldFail")}</Failed> : keep.loading && keep.data === undefined ? <Loading rows={1} /> : keep.data === undefined ? <Note>{st("panelsB.set.ownersChoose")}</Note>
        : <Rows label={st("panelsB.set.thisSpace")}><Row title={st("panelsB.set.keep")} sub={st("panelsB.set.keepSub")}>{edit ? <Select aria-label={st("panelsB.set.keep")} style={{ width: "auto" }} value={keep.data === null ? "forever" : String(keep.data)} onChange={(event) => change(CHAT_RETENTION_OPTIONS.find((option) => String(option.value ?? "forever") === event.target.value)?.value ?? null)}>{CHAT_RETENTION_OPTIONS.map((option) => <option key={option.label} value={option.value ?? "forever"}>{retentionWords(option.value)}</option>)}</Select> : <Pill>{retentionWords(keep.data)}</Pill>}</Row></Rows>}
      <MyData spaceId={spaceId} session={session} />
      {process.env.NEXT_PUBLIC_PARTNER_CLIENTS === "true" && spaceId && edit ? <PartnerAccess spaceId={spaceId} session={session} /> : null}
      {spaceId && edit ? <details className="n-details" onToggle={(event) => { if (event.currentTarget.open) setCopies(true); }}><summary>{st("panelsB.set.copies")}</summary>{copies ? <div style={{ paddingBottom: 12 }}><SafeCopies spaceId={spaceId} session={session} /></div> : null}</details> : null}
    </>
  );
}
