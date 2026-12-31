"use client";

import * as React from "react";
import { LANGUAGE_NAMES, SUPPORTED_LOCALES } from "@/lib/i18n/catalog";
import { t, dateLocale } from "@/lib/i18n/translator";
import { LOCALE_COOKIE, localeCookie } from "@/lib/user-locale";
import { getSpaceDefaultLanguage, setSpaceDefaultLanguage } from "@/lib/space-language";
import { getChatRetention, getProductUserBillingStatus, listMyProductInbox, markMyProductInboxNotificationRead, setChatRetention, updateMe, type ChatRetentionDays } from "@/lib/api";
import { useProductAuth } from "@/lib/auth-provider";
import { CHAT_RETENTION_OPTIONS, chatRetentionLabel } from "@/lib/member-roles";
import { usePresentationProfile } from "@/lib/presentation-profile";
import { canManageSpaceSettings } from "@/lib/roles";
import { Button, Failed, Input, Loading, More, Note, PanelHead, Pill, Row, Rows, Segment, Select, Switch, useFeedback, useLoad } from "../kit";
import { Icon } from "../icons";
import { useShell } from "../shell/ShellData";
import { useThemeMode } from "../theme";
import ImportChats from "./ImportChats";
import { MyData } from "./people/MyData";
import { OwnKeys } from "./people/OwnKeys";
import { Problem, SpaceFace, errorText, statusOf, useAct, type Scope } from "./people/parts";
import { SafeCopies } from "./people/SafeCopies";
import { plainName } from "./people/words";
import type { PanelProps } from "./registry";
import { Alerts } from "./work/Alerts";
import { count, shortDate } from "./work/format";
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

const TABS = [{ value: "you", label: "You" }, { value: "alerts", label: "Alerts" }, { value: "ai", label: "AI" }, { value: "safety", label: "Safety" }, { value: "data", label: "Data" }] as const;
type Tab = (typeof TABS)[number]["value"];
/** Older links name the sections of the former page. */
const OLD: Record<string, Tab | undefined> = { general: "you", billing: "you", notifications: "alerts", autonomy: "safety", privacy: "data", contract: "data" };
const asTab = (value: string | null | undefined): Tab | undefined => TABS.find((item) => item.value === value)?.value ?? (value ? OLD[value] : undefined);
const LANGUAGES = ["en", "ar", "bn", "zh", "cs", "da", "nl", "fi", "fr", "de", "el", "he", "hi", "hu", "id", "it", "ja", "ko", "ms", "nb", "pl", "pt", "pt-BR", "ro", "ru", "es", "sw", "sv", "tl", "th", "tr", "uk", "ur", "vi"];
const languageName = (tag: string) => { try { return new Intl.DisplayNames([dateLocale()], { type: "language" }).of(tag) ?? tag; } catch { return tag; } };

const Look = () => { const { mode, set } = useThemeMode(); return <Row title="Appearance"><Segment label="Appearance" value={mode} onChange={set} options={[{ value: "system", label: "System" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]} /></Row>; };

export default function Settings({ spaceId, session, small, rest }: PanelProps) {
  const { me, space, go } = useShell();
  const [tab, setTab] = React.useState<Tab>(asTab(rest[0]) ?? "you");
  React.useEffect(() => { const wanted = asTab(rest[0]) ?? asTab(new URLSearchParams(window.location.search).get("section")); if (wanted) setTab(wanted); }, [rest]);
  const edit = canManageSpaceSettings(Boolean(spaceId), space?.role), scope = { spaceId, session };
  if (small) return <><PanelHead title="Settings" /><Rows><Look /><Row title="Signed in as" sub={me?.email ?? "Your account"} /><Row title="All settings" onOpen={() => go("settings")}><Icon name="chevronRight" size={16} /></Row></Rows></>;
  return (
    <>
      <PanelHead title="Settings"><Segment label="Section" value={tab} onChange={setTab} options={TABS.filter((item) => spaceId || item.value === "you" || item.value === "data").map((item) => ({ ...item }))} /></PanelHead>
      <div key={spaceId} className="n-stack" style={{ marginTop: 14 }}>
        {tab === "alerts" ? <Alerts {...scope} /> : tab === "ai" ? <Ai {...scope} edit={edit} />
          : tab === "safety" ? <><SpaceRules {...scope} /><More title="Limits for a day and a month"><Limits {...scope} canEdit={edit} /></More><Rows><Row title="Waiting for your yes" sub="Emails, payments and pages your bots asked about" onOpen={() => go("approvals")}><Icon name="chevronRight" size={16} /></Row><Row title="Rules for one bot" onOpen={() => go("rules")}><Icon name="chevronRight" size={16} /></Row></Rows></>
            : tab === "data" ? <><Data {...scope} edit={edit} />{spaceId && <More title="Import from ChatGPT or Claude"><ImportChats {...scope} /></More>}</> : <You {...scope} />}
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
  const setLanguage = (next: string, undo = true) => act("language", async () => { await updateMe(rootId, session, { preferred_language: next || null }); setSaved((now) => ({ ...now, language: next })); setOther(null); }, next ? `Bots answer you in ${languageName(next)}` : "Bots follow your language", undo ? () => void setLanguage(language, false) : undefined);
  return (
    <>
      <Rows>
        {name === null ? <Row title="Your name" sub={shown || "Not set"}><Button size="small" tone="line" onClick={() => setName(shown)}>Change</Button></Row>
          : <form className="n-line" style={{ padding: "10px 0" }} onSubmit={(event) => { event.preventDefault(); void act("name", async () => { await updateMe(rootId, session, { display_name: name.trim() }); setSaved((now) => ({ ...now, name: name.trim() })); setName(null); }, "Name saved"); }}><Input autoFocus aria-label="Your name" maxLength={80} value={name} onChange={(event) => setName(event.target.value)} style={{ flex: "1 1 160px", width: "auto" }} /><Button type="submit" size="big" tone="dark" disabled={!name.trim()} busy={busy === "name"}>Save</Button><Button size="big" onClick={() => setName(null)}>Cancel</Button></form>}
        <Row title="Signed in as" sub={me?.email ?? "Your account"}>{me && !me.email_verified && me.email ? <Button size="small" tone="line" onClick={() => window.location.assign(href("verify-email"))}>Confirm email</Button> : null}<Button size="small" tone="line" icon="signOut" busy={busy === "out"} onClick={() => void act("out", async () => { await signOut(); window.location.assign("/"); })}>Sign out</Button></Row>
        <Row title="Language bots answer you in"><Select aria-label="Language bots answer you in" style={{ width: "auto", maxWidth: 190 }} value={other !== null ? "other" : language} disabled={busy === "language"} onChange={(event) => event.target.value === "other" ? setOther("") : void setLanguage(event.target.value)}>
          <option value="">Same as I write</option>{[...new Set([...LANGUAGES, ...(language ? [language] : [])])].map((tag) => <option key={tag} value={tag}>{languageName(tag)}</option>)}<option value="other">Another one</option></Select></Row>
        {other !== null ? <form className="n-line" style={{ padding: "10px 0" }} onSubmit={(event) => { event.preventDefault(); void setLanguage(other.trim()); }}><Input autoFocus aria-label="Language code" placeholder="sw-KE" value={other} onChange={(event) => setOther(event.target.value)} style={{ flex: "1 1 120px", width: "auto" }} /><Button type="submit" size="big" tone="dark" disabled={!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(other.trim())}>Save</Button><Button size="big" onClick={() => setOther(null)}>Cancel</Button></form> : null}
        <Row title={t("lang.label")} sub={t("lang.partial")}><Select aria-label={t("lang.label")} style={{ width: "auto", maxWidth: 190 }} value={uiLanguage} onChange={(event) => { document.cookie = localeCookie(event.target.value, window.location.protocol === "https:"); window.location.reload(); }}>
          <option value="">{t("lang.browser")}</option>{SUPPORTED_LOCALES.map((locale) => <option key={locale} value={locale} lang={locale}>{LANGUAGE_NAMES[locale]}</option>)}</Select></Row>
        <SpaceLanguage />
        <Look />
      </Rows>
      <Problem>{error}</Problem>
      {space ? <Rows label="This Space">
        <Row lead={<SpaceFace name={space.name} />} title={space.name} sub="Parts, shared notes and your other Spaces" onOpen={() => go("spaces")}><Icon name="chevronRight" size={16} /></Row>
        {([["members", "Members", "Invite people and set what they may do"], ["apps", "Apps", "Accounts your bots can use"], ["channels", "Channels", "Email, phone, voice and chat"], ["computers", "Computers", "Computers bots can work on"], ["plan", "Plan and usage", "What you have and what it costs"], ["api-keys", "API keys", "Let your own programs use your bots"]] as const).map(([to, title, sub]) => <Row key={to} title={title} sub={sub} onOpen={() => go(to)}><Icon name="chevronRight" size={16} /></Row>)}
      </Rows> : null}
      <Payments session={session} />
      {spaceId ? <More title="For support"><Rows>
        <Row title="Show internal numbers" sub="Support may ask you for them"><Switch label="Show internal numbers" on={ids} disabled={detail.loading || busy === "ids"} onChange={(on) => void act("ids", () => detail.saveFilters(on ? detail.filters.filter((item) => item !== "identifiers") : [...detail.filters, "identifiers"]))} /></Row>
        {ids ? <><Row title="Space number" sub={<span style={{ overflowWrap: "anywhere", userSelect: "all" }}>{spaceId}</span>} />{manifest?.space_type_id ? <Row title="Made from" sub={manifest.space_type_id} /> : null}</> : null}</Rows></More> : null}
    </>
  );
}

const PAID: Record<string, string> = { active: "Active", trialing: "Trial", past_due: "Payment is late", unpaid: "Not paid", canceled: "Ended", paused: "Paused", incomplete: "Payment not finished" };

/** A subscription of the person, apart from the Space's plan. Most people have none, and then nothing shows. */
function Payments({ session }: Pick<Scope, "session">) {
  const { rootId } = useShell();
  const { busy, error, act } = useAct();
  const { data, setData } = useLoad(async () => {
    const [billing, inbox] = await Promise.all([getProductUserBillingStatus(rootId, session).catch(() => null), listMyProductInbox(rootId, session).catch(() => null)]);
    return { billing, notices: inbox?.data ?? [], next: inbox?.next_cursor ?? null };
  }, [rootId]);
  const plan = data?.billing?.subscription;
  if (!data || (!plan && !data.notices.length)) return null;
  const sent = data.billing?.notifications ?? [], queued = data.billing?.dispatches.filter((item) => item.status !== "sent").length ?? 0;
  return (
    <Rows label="Your own payments">
      {plan ? <Row title={plan.plan_tier ? plainName(plan.plan_tier) : "Your subscription"} sub={[PAID[plan.status] ?? plainName(plan.status), plan.current_period_end ? `this period ends ${shortDate(plan.current_period_end)}` : ""].filter(Boolean).join(", ")} /> : null}
      {data.notices.map((item) => <Row key={item.id} title={item.title} sub={`${item.body} ${shortDate(item.created_at)}`}>{item.status === "unread" ? <Button size="small" busy={busy === item.id} onClick={() => void act(item.id, async () => { await markMyProductInboxNotificationRead(rootId, session, item.id); setData((now) => now && { ...now, notices: now.notices.map((one) => one.id === item.id ? { ...one, status: "read" } : one) }); })}>Mark as read</Button> : null}</Row>)}
      {data.next ? <div style={{ padding: "8px 0" }}><Button size="small" busy={busy === "older"} onClick={() => void act("older", async () => { const page = await listMyProductInbox(rootId, session, { cursor: data.next! }); setData((now) => now && { ...now, notices: [...now.notices, ...page.data], next: page.next_cursor ?? null }); })}>Show older</Button></div> : null}
      {sent.length || queued ? <p className="n-grey n-small" style={{ padding: "8px 0" }}>{[sent.length ? sent[0]!.provider_outcome === "provider_accepted" ? `We emailed you about this on ${shortDate(sent[0]!.last_attempt_at)}` : "Our last email about this may not have reached you" : "", queued ? `${count(queued, "email")} on the way` : ""].filter(Boolean).join(". ")}.</p> : null}
      <Problem>{error}</Problem>
    </Rows>
  );
}

function Ai({ edit, ...scope }: Scope & { edit: boolean }) {
  const { go } = useShell();
  return (
    <>
      <Rows>{([["model", "Model and effort", "What bots think with, and what reads voice and pictures"], ["channels", "Voice", "How bots sound, and what writes down your speech"], ["files", "Reading scans and videos", "Turn it on or off under Files"], ["memory", "Words to spell right", "Names and terms, under Memory"]] as const).map(([to, title, sub]) => <Row key={title} title={title} sub={sub} onOpen={() => go(to)}><Icon name="chevronRight" size={16} /></Row>)}</Rows>
      <div><span className="n-label">Your own key</span><OwnKeys {...scope} edit={edit} /></div>
    </>
  );
}

function Data({ spaceId, session, edit }: Scope & { edit: boolean }) {
  const { say, confirm } = useFeedback();
  const [copies, setCopies] = React.useState(false);
  const keep = useLoad(async () => spaceId ? getChatRetention(spaceId, session).then((next) => next.retention_days, (cause: unknown) => { if ([403, 404].includes(statusOf(cause) ?? 0)) return undefined; throw cause; }) : undefined, [spaceId]);
  const write = async (next: ChatRetentionDays) => { try { await setChatRetention(spaceId, next, session); } catch (cause) { throw new Error(errorText(cause)); } keep.setData(next); say(next === null ? t("t.chatsKept") : t("t.chatsKeptFor", { period: chatRetentionLabel(next) })); };
  const change = (next: ChatRetentionDays) => {
    const now = keep.data ?? null;
    if (next !== null && (now === null || next < now)) confirm({ title: `Delete chats older than ${chatRetentionLabel(next)}?`, text: "This goes for everyone in this Space, starting with the next nightly clean-up. Deleted chats can't be brought back. Chats on hold are kept.", yes: "Delete old chats", red: true, run: () => write(next) });
    else void write(next).catch((cause: Error) => say(cause.message));
  };
  return (
    <>
      {!spaceId ? null : keep.error ? <Failed onRetry={() => void keep.reload()}>The setting for old chats did not load.</Failed> : keep.loading && keep.data === undefined ? <Loading rows={1} /> : keep.data === undefined ? <Note>Owners and admins choose how long chats in this Space are kept.</Note>
        : <Rows label="This Space"><Row title="Keep chats" sub="Older messages are deleted for everyone in this Space">{edit ? <Select aria-label="Keep chats" style={{ width: "auto" }} value={keep.data === null ? "forever" : String(keep.data)} onChange={(event) => change(CHAT_RETENTION_OPTIONS.find((option) => String(option.value ?? "forever") === event.target.value)?.value ?? null)}>{CHAT_RETENTION_OPTIONS.map((option) => <option key={option.label} value={option.value ?? "forever"}>{option.label}</option>)}</Select> : <Pill>{chatRetentionLabel(keep.data)}</Pill>}</Row></Rows>}
      <MyData spaceId={spaceId} session={session} />
      {spaceId && edit ? <details className="n-details" onToggle={(event) => { if (event.currentTarget.open) setCopies(true); }}><summary>Safe copies of this Space</summary>{copies ? <div style={{ paddingBottom: 12 }}><SafeCopies spaceId={spaceId} session={session} /></div> : null}</details> : null}
    </>
  );
}
