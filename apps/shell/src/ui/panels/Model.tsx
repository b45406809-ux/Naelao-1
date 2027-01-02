"use client";

import { t } from "@/lib/i18n/screens/panels-b";
import { t as st } from "@/lib/i18n/screens/chat";
import * as React from "react";
import {
  DEFAULT_EMBEDDING_MODEL, DEFAULT_MEDIA_STT_MODEL, DEFAULT_TTS_MODEL, DEFAULT_VISION_MODEL, EMBEDDING_MODELS, STT_MODELS, TTS_MODELS, VISION_MODELS,
  effortOptionsForModel, labelForCatalogModel, planOpensAnyModel, speedOptions, type SpeedLevel,
} from "@naelao/billing-core";
import { compactSession, getContextUsage, setMediaModel, updateModelConfig } from "@/lib/api";
import { priceLine } from "@/lib/bot-model";
import { bestFor, effortLabel, speedLabel } from "@/lib/model-words";
import { accessForCatalogModel, formatUsdPer1M, lowestPlanFor, searchCatalogModels, type PublicCatalogModel } from "@/lib/model-catalog";
import { Bar, Button, Empty, More, Note, PanelHead, Row, Rows, SearchField, Segment, Select, useLoad } from "../kit";
import { Icon } from "../icons";
import { useEngine } from "../shell/SessionContext";
import { useShell } from "../shell/ShellData";
import { modelName, offered } from "./bots/logic";
import { useAct, useRights, type Scope } from "./bots/parts";
import type { PanelProps } from "./registry";

const price = (into: number | null, out: number | null) => t("panelsB.model.price", { input: formatUsdPer1M(into), output: formatUsdPer1M(out) });
const credits = (amount: number) => amount < 0.01 ? t("panelsB.model.tinyCredits") : t("panelsB.model.credits", { amount: String(amount < 1 ? Math.round(amount * 100) / 100 : amount < 10 ? Math.round(amount * 10) / 10 : Math.round(amount)) });
const effortWords = (level: string) => level === "low" ? t("panelsB.model.effort.low") : level === "medium" ? t("panelsB.model.effort.medium") : level === "high" ? t("panelsB.model.effort.high") : level === "ultra" ? t("panelsB.model.effort.ultra") : undefined;

export default function Model({ spaceId, session, bot, small }: PanelProps) {
  const { model, agents } = useEngine();
  const { manifest, go } = useShell();
  const { admin, mine } = useRights(bot);
  // In a bot's session the choice is saved for the bot, so only its owner or an admin may pick.
  const fixed = Boolean(bot) && !admin && !mine;
  const { busy, error: failed, act } = useAct();
  const [saved, setSaved] = React.useState<string | null>(null);
  const efforts = effortOptionsForModel(model.selected), effort = efforts.find((one) => one.level === model.effort);
  const speeds = speedOptions(), speed = speeds.find((one) => one.level === model.speed);
  const choices = (model.catalog?.plan_models ?? []).filter((one) => offered(one.model));
  const nameOf = (id: string) => choices.find((one) => one.model === id)?.label ?? model.catalog?.models.find((one) => one.model === id)?.name ?? labelForCatalogModel(id) ?? modelName(id);
  const cost = [model.recentAverageCredits ? t("panelsB.model.lately", { credits: credits(model.recentAverageCredits) }) : "", model.estimatedCredits ? t("panelsB.model.next", { credits: credits(model.estimatedCredits) }) : ""].filter(Boolean).join(" ") || (model.catalog ? t("panelsB.model.unknownCost") : undefined);
  const helpers = agents.options.map((one) => ({ ...one, name: /default\)$/i.test(one.name) ? t("panelsB.model.botItself") : one.name }));
  if (small) return <><PanelHead title={t("panelsB.model.title")} /><Rows><Row title={nameOf(model.selected)} sub={[effort && t("panelsB.model.effortPart", { level: effortLabel(effort.level) }), speed && t("panelsB.model.speedPart", { level: speedLabel(speed.level) })].filter(Boolean).join(", ")} /></Rows><Full spaceId={spaceId} session={session} small /></>;
  const spaceDefault = saved ?? manifest?.model;
  return (
    <div className="n-stack">
      <PanelHead title={t("panelsB.model.title")} lead={[bot && (fixed ? t("panelsB.model.ownerOnly", { name: bot.name }) : t("panelsB.model.everywhere", { name: bot.name })), cost].filter(Boolean).join(" ") || undefined} />
      {model.replaced && <Note tone="warn">{st(model.replacedByPlan ? "chat.modelNotInPlan" : "chat.modelReplaced", { old: nameOf(model.replaced), now: nameOf(model.selected) })}</Note>}
      {choices.length === 0 ? <Rows><Row title={nameOf(model.selected)}><Icon name="check" size={18} /></Row></Rows>
        : <Rows>{[...choices].sort((a, b) => Number(b.model === model.selected) - Number(a.model === model.selected) || Number(b.isDefault) - Number(a.isDefault)).slice(0, 4).map((one) => <Row key={one.model} title={one.label} sub={`${bestFor(one.bestFor)} · ${priceLine(one)}`} pressed={one.model === model.selected} onOpen={fixed ? undefined : () => model.set(one.model)}>{one.isDefault && <span className="n-chip soft">{t("panelsB.model.default")}</span>}{one.model === model.selected && <Icon name="check" size={18} />}</Row>)}
          {!choices.some((one) => one.model === model.selected) && <Row title={nameOf(model.selected)}><Icon name="check" size={18} /></Row>}</Rows>}
      <Rows>
        {efforts.length > 1 && <Row title={t("panelsB.model.effortLabel")} sub={effortWords(model.effort)}><Segment label={t("panelsB.model.effortLabel")} value={model.effort} options={efforts.map((one) => ({ value: one.level, label: effortLabel(one.level) }))} onChange={model.setEffort} /></Row>}
        <Row title={t("panelsB.model.speed")} sub={speed?.multiplier === 1 ? t("panelsB.model.usualSpeed") : t("panelsB.model.usesTimes", { times: String(speed?.multiplier) })}><Select aria-label={t("panelsB.model.speed")} value={model.speed} style={{ width: "auto", minHeight: 38 }} onChange={(event) => model.setSpeed(event.target.value as SpeedLevel)}>{speeds.map((one) => <option key={one.level} value={one.level}>{one.multiplier === 1 ? speedLabel(one.level) : t("panelsB.model.timesCredits", { label: speedLabel(one.level), times: one.multiplier })}</option>)}</Select></Row>
        {helpers.length > 1 && <Row title={t("panelsB.model.who")}><Select aria-label={t("panelsB.model.who")} value={agents.selected ?? helpers[0]!.id} style={{ width: "auto", maxWidth: 190, minHeight: 38 }} onChange={(event) => agents.set(event.target.value)}>{helpers.map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}</Select></Row>}
      </Rows>
      <Full spaceId={spaceId} session={session} />
      {model.catalog && !fixed && <More title={t("panelsB.model.all")}><Catalog choices={choices.slice(0, 40)} models={model.catalog.models.filter((one) => offered(one.model))} forBot={Boolean(bot)} creditLimitsOn={model.catalog.credit_limits_on} tier={model.catalog.plan_tier} stale={model.catalog.catalog_stale} missing={!model.catalog.catalog_available} selected={model.selected} onPick={model.set} onPlans={() => go("plan")} /></More>}
      {admin && manifest && <More title={t("panelsB.model.wholeSpace")}>
        <Rows><Row title={t("panelsB.model.everyoneStarts")} sub={spaceDefault ? nameOf(spaceDefault) : t("panelsB.model.usual")}>{spaceDefault !== model.selected && <Button tone="line" busy={busy === "space"} onClick={() => void act("space", async () => { await updateModelConfig(spaceId, session, model.selected, model.effort); setSaved(model.selected); }, t("panelsB.model.savedSpace"))}>{t("panelsB.model.useThis")}</Button>}</Row></Rows>
        <Media spaceId={spaceId} session={session} current={{ sttModel: manifest.stt_model, ttsModel: manifest.tts_model, visionModel: manifest.vision_model, embeddingModel: manifest.embedding_model }} />
      </More>}
      {failed && <Note tone="bad">{failed}</Note>}
    </div>
  );
}

/** How much of what the model can read at once this chat already takes. */
function Full({ spaceId, session, small }: Scope & { small?: boolean }) {
  const engine = useEngine();
  const chat = engine.chatSessionId;
  const { busy, error: failed, act } = useAct();
  const { data, error, reload } = useLoad(async () => chat ? getContextUsage(spaceId, chat, session, engine.model.selected) : null, [spaceId, chat, engine.model.selected, engine.isLoading]);
  if (!chat || error || !data) return null;
  const parts = (data.breakdown ?? []).filter((part) => part.tokens > 0 && part.key !== "free");
  return (
    <div className="n-stack" style={{ gap: 8 }}>
      <span className="n-line" style={{ justifyContent: "space-between" }}><span>{t("panelsB.model.full", { percent: data.percent_full })}</span>{!small && data.percent_full >= 20 && <Button size="small" tone="soft" busy={busy === "short"} onClick={() => void act("short", async () => { await compactSession(spaceId, chat, session); await reload(); }, t("panelsB.model.shortened"))}>{t("panelsB.model.shorten")}</Button>}</span>
      <Bar thin value={data.percent_full} label={t("panelsB.model.howFull")} />
      {!small && data.percent_full >= 70 && <span className="n-small n-grey">{t("panelsB.model.shortening")}</span>}
      {!small && parts.length > 0 && <More title={t("panelsB.model.room")}><Rows>{parts.map((part) => <Row key={part.key} title={part.label}><span className="n-small n-grey">{data.current_tokens ? `${Math.max(1, Math.round((part.tokens / data.current_tokens) * 100))}%` : ""}</span></Row>)}</Rows></More>}
      {failed && <Note tone="bad">{failed}</Note>}
    </div>
  );
}

interface PlanChoice { model: string; label: string; bestFor: string; listInUsdPer1M: number; listOutUsdPer1M: number; isDefault: boolean }
const planName = (plan: "free" | "growth" | "business" | "enterprise") => ({ free: "Free", growth: "Growth", business: "Business", enterprise: "Enterprise" })[plan];
export function Catalog({ choices, models, tier, creditLimitsOn, forBot, stale, missing, selected, onPick, onPlans }: { choices: PlanChoice[]; models: PublicCatalogModel[]; tier: string; forBot: boolean; creditLimitsOn?: boolean | undefined; stale: boolean; missing: boolean; selected: string; onPick: (model: string) => void; onPlans: () => void }) {
  const [search, setSearch] = React.useState("");
  const [wanted, setWanted] = React.useState<{ name: string; message: string; upgrade: boolean } | null>(null);
  const known = new Set(choices.map((one) => one.model)), needle = search.trim().toLowerCase();
  const mine = choices.filter((one) => !needle || `${one.label} ${one.model}`.toLowerCase().includes(needle));
  const others = needle ? searchCatalogModels(models, search, 30).filter((one) => !known.has(one.model)) : [];
  const mark = (id: string) => id === selected && <Icon name="check" size={18} />;
  return (
    <div className="n-stack">
      <SearchField value={search} onChange={setSearch} placeholder={t("panelsB.model.search", { count: models.length || choices.length })} />
      {wanted && <Note tone="warn"><strong>{wanted.name}: </strong>{wanted.message} {wanted.upgrade && <Button size="small" tone="line" onClick={onPlans}>{t("panelsB.model.seePlans")}</Button>}</Note>}
      {mine.length > 0 && <Rows label={t("panelsB.model.inPlan")}>{mine.map((one) => <Row key={one.model} title={one.label} sub={`${bestFor(one.bestFor)} · ${priceLine(one)}`} pressed={one.model === selected} onOpen={() => { setWanted(null); onPick(one.model); }}>{one.isDefault && <span className="n-chip soft">{t("panelsB.model.default")}</span>}{mark(one.model)}</Row>)}</Rows>}
      {others.length > 0 && <Rows label={t("panelsB.model.more")}>{others.map((one) => {
        const access = accessForCatalogModel(tier, one, creditLimitsOn), lowest = access.allowed ? null : lowestPlanFor(one, creditLimitsOn);
        // A bot keeps to its plan's list, even where the plan itself would allow the model.
        const message = !one.tools ? t("panelsB.model.noTools") : access.allowed ? (forBot && !planOpensAnyModel(tier, creditLimitsOn) ? t("panelsB.model.botList") : null) : lowest ? t("panelsB.model.onPlan", { plan: planName(lowest) }) : access.message;
        return <Row key={one.model} title={one.name} sub={price(one.inUsdPer1M, one.outUsdPer1M)} onOpen={() => { if (message) setWanted({ name: one.name, message, upgrade: Boolean(lowest) }); else { setWanted(null); onPick(one.model); } }}>
          {message ? <span className="n-small n-grey">{lowest ? message : t("panelsB.model.notInPlan")}</span> : mark(one.model)}
        </Row>; })}</Rows>}
      {needle && !mine.length && !others.length && <Empty title={t("panelsB.model.noMatch")} />}
      <span className="n-small n-grey">{t("panelsB.model.prices")}{stale ? ` ${t("panelsB.model.old")}` : ""}{missing ? ` ${t("panelsB.model.listMissing")}` : ""}</span>
    </div>
  );
}

type MediaField = "sttModel" | "ttsModel" | "visionModel" | "embeddingModel";
const size = (id: string) => EMBEDDING_MODELS[id]?.dimensions;
const MEDIA: Array<{ field: MediaField; title: () => string; sub: () => string; options: readonly string[]; usual: string }> = [
  { field: "sttModel", title: () => t("panelsB.model.listening"), sub: () => t("panelsB.model.listeningSub"), options: STT_MODELS, usual: DEFAULT_MEDIA_STT_MODEL },
  { field: "ttsModel", title: () => t("panelsB.model.speaking"), sub: () => t("panelsB.model.speakingSub"), options: TTS_MODELS, usual: DEFAULT_TTS_MODEL },
  { field: "visionModel", title: () => t("panelsB.model.seeing"), sub: () => t("panelsB.model.seeingSub"), options: VISION_MODELS, usual: DEFAULT_VISION_MODEL },
  // Another size would make everything stored so far unfindable.
  { field: "embeddingModel", title: () => t("panelsB.model.finding"), sub: () => t("panelsB.model.findingSub"), options: Object.keys(EMBEDDING_MODELS).filter((id) => size(id) === size(DEFAULT_EMBEDDING_MODEL)), usual: DEFAULT_EMBEDDING_MODEL },
];
function Media({ spaceId, session, current }: Scope & { current: Partial<Record<MediaField, string | null | undefined>> }) {
  const { busy, error, act } = useAct();
  const [mine, setMine] = React.useState<Partial<Record<MediaField, string | null>>>({});
  return (
    <>
      <Rows>{MEDIA.map((row) => { const value = (row.field in mine ? mine[row.field] : current[row.field]) ?? row.usual; return (
        <Row key={row.field} title={row.title()} sub={row.sub()}><Select aria-label={row.title()} value={value} disabled={Boolean(busy)} style={{ width: "auto", maxWidth: 190, minHeight: 38 }} onChange={(event) => { const next = event.target.value === row.usual ? null : event.target.value; void act(row.field, () => setMediaModel(spaceId, session, row.field, next), t("panelsB.model.saved")).then((ok) => { if (ok) setMine((now) => ({ ...now, [row.field]: next })); }); }}>
          {[...new Set([value, ...row.options.filter(offered)])].map((id) => <option key={id} value={id}>{id === row.usual ? t("panelsB.model.usualMark", { name: modelName(id) }) : modelName(id)}</option>)}
        </Select></Row>); })}</Rows>
      {error && <Note tone="bad">{error}</Note>}
    </>
  );
}
