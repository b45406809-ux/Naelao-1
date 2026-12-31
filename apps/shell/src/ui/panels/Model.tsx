"use client";

import * as React from "react";
import {
  DEFAULT_EMBEDDING_MODEL, DEFAULT_MEDIA_STT_MODEL, DEFAULT_TTS_MODEL, DEFAULT_VISION_MODEL, EMBEDDING_MODELS, STT_MODELS, TTS_MODELS, VISION_MODELS,
  effortOptionsForModel, labelForCatalogModel, speedOptions, type SpeedLevel,
} from "@naelao/billing-core";
import { compactSession, getContextUsage, setMediaModel, updateModelConfig } from "@/lib/api";
import { priceLine } from "@/lib/bot-model";
import { accessForCatalogModel, formatUsdPer1M, searchCatalogModels, type PublicCatalogModel } from "@/lib/model-catalog";
import { Bar, Button, Empty, More, Note, PanelHead, Row, Rows, SearchField, Segment, Select, useLoad } from "../kit";
import { Icon } from "../icons";
import { useEngine } from "../shell/SessionContext";
import { useShell } from "../shell/ShellData";
import { modelName, offered } from "./bots/logic";
import { useAct, useRights, type Scope } from "./bots/parts";
import type { PanelProps } from "./registry";

const price = (into: number | null, out: number | null) => `${formatUsdPer1M(into)} in, ${formatUsdPer1M(out)} out`;
const credits = (amount: number) => amount < 0.01 ? "less than 0.01 credits" : `${amount < 1 ? Math.round(amount * 100) / 100 : amount < 10 ? Math.round(amount * 10) / 10 : Math.round(amount)} credits`;
const EFFORT: Record<string, string> = { low: "Quick answers, fewest credits", medium: "Right for most work", high: "Thinks longer, for tricky work", ultra: "Thinks longest and uses the most credits" };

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
  const cost = [model.recentAverageCredits ? `Lately an answer with it cost you ${credits(model.recentAverageCredits)}.` : "", model.estimatedCredits ? `The next one costs about ${credits(model.estimatedCredits)}.` : ""].filter(Boolean).join(" ") || (model.catalog ? "What an answer costs isn't known yet." : undefined);
  const helpers = agents.options.map((one) => ({ ...one, name: /default\)$/i.test(one.name) ? "The bot itself" : one.name }));
  if (small) return <><PanelHead title="Model" /><Rows><Row title={nameOf(model.selected)} sub={[effort && `${effort.label} effort`, speed && `${speed.label} speed`].filter(Boolean).join(", ")} /></Rows><Full spaceId={spaceId} session={session} small /></>;
  const spaceDefault = saved ?? manifest?.model;
  return (
    <div className="n-stack">
      <PanelHead title="Model" lead={[bot && (fixed ? `Only ${bot.name}'s owner or an admin can change its model.` : `${bot.name} uses this everywhere, unless a channel has its own.`), cost].filter(Boolean).join(" ") || undefined} />
      {choices.length === 0 ? <Rows><Row title={nameOf(model.selected)}><Icon name="check" size={18} /></Row></Rows>
        : <Rows>{[...choices].sort((a, b) => Number(b.model === model.selected) - Number(a.model === model.selected) || Number(b.isDefault) - Number(a.isDefault)).slice(0, 4).map((one) => <Row key={one.model} title={one.label} sub={`${one.bestFor} · ${priceLine(one)}`} pressed={one.model === model.selected} onOpen={fixed ? undefined : () => model.set(one.model)}>{one.model === model.selected && <Icon name="check" size={18} />}</Row>)}
          {!choices.some((one) => one.model === model.selected) && <Row title={nameOf(model.selected)}><Icon name="check" size={18} /></Row>}</Rows>}
      <Rows>
        {efforts.length > 1 && <Row title="Effort" sub={EFFORT[model.effort]}><Segment label="Effort" value={model.effort} options={efforts.map((one) => ({ value: one.level, label: one.label }))} onChange={model.setEffort} /></Row>}
        <Row title="Speed" sub={speed?.multiplier === 1 ? "The usual speed, fewest credits" : `Uses ${speed?.multiplier} times the credits`}><Select aria-label="Speed" value={model.speed} style={{ width: "auto", minHeight: 38 }} onChange={(event) => model.setSpeed(event.target.value as SpeedLevel)}>{speeds.map((one) => <option key={one.level} value={one.level}>{one.label}{one.multiplier === 1 ? "" : `, ${one.multiplier}x credits`}</option>)}</Select></Row>
        {helpers.length > 1 && <Row title="Who answers"><Select aria-label="Who answers" value={agents.selected ?? helpers[0]!.id} style={{ width: "auto", maxWidth: 190, minHeight: 38 }} onChange={(event) => agents.set(event.target.value)}>{helpers.map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}</Select></Row>}
      </Rows>
      <Full spaceId={spaceId} session={session} />
      {model.catalog && !fixed && <More title="All models"><Catalog choices={choices.slice(0, 40)} models={bot ? [] : model.catalog.models.filter((one) => offered(one.model))} tier={model.catalog.plan_tier} stale={model.catalog.catalog_stale} missing={!model.catalog.catalog_available} selected={model.selected} onPick={model.set} onPlans={() => go("plan")} /></More>}
      {admin && manifest && <More title="For the whole Space">
        <Rows><Row title="Everyone starts with" sub={spaceDefault ? nameOf(spaceDefault) : "The usual model"}>{spaceDefault !== model.selected && <Button tone="line" busy={busy === "space"} onClick={() => void act("space", async () => { await updateModelConfig(spaceId, session, model.selected, model.effort); setSaved(model.selected); }, "Saved for the Space")}>Use this one</Button>}</Row></Rows>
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
      <span className="n-line" style={{ justifyContent: "space-between" }}><span>This chat is {data.percent_full}% full</span>{!small && data.percent_full >= 20 && <Button size="small" tone="soft" busy={busy === "short"} onClick={() => void act("short", async () => { await compactSession(spaceId, chat, session); await reload(); }, "Shortened")}>Shorten it</Button>}</span>
      <Bar thin value={data.percent_full} label="How full this chat is" />
      {!small && data.percent_full >= 70 && <span className="n-small n-grey">Shortening keeps a summary and makes room. Your messages stay.</span>}
      {!small && parts.length > 0 && <More title="What takes the room"><Rows>{parts.map((part) => <Row key={part.key} title={part.label}><span className="n-small n-grey">{data.current_tokens ? `${Math.max(1, Math.round((part.tokens / data.current_tokens) * 100))}%` : ""}</span></Row>)}</Rows></More>}
      {failed && <Note tone="bad">{failed}</Note>}
    </div>
  );
}

interface PlanChoice { model: string; label: string; bestFor: string; listInUsdPer1M: number; listOutUsdPer1M: number }
function Catalog({ choices, models, tier, stale, missing, selected, onPick, onPlans }: { choices: PlanChoice[]; models: PublicCatalogModel[]; tier: string; stale: boolean; missing: boolean; selected: string; onPick: (model: string) => void; onPlans: () => void }) {
  const [search, setSearch] = React.useState("");
  const [wanted, setWanted] = React.useState<{ name: string; message: string; upgrade: boolean } | null>(null);
  const known = new Set(choices.map((one) => one.model)), needle = search.trim().toLowerCase();
  const mine = choices.filter((one) => !needle || `${one.label} ${one.model}`.toLowerCase().includes(needle));
  const others = needle ? searchCatalogModels(models, search, 30).filter((one) => !known.has(one.model)) : [];
  const mark = (id: string) => id === selected && <Icon name="check" size={18} />;
  return (
    <div className="n-stack">
      <SearchField value={search} onChange={setSearch} placeholder={`Search ${models.length || choices.length} models`} />
      {wanted && <Note tone="warn"><strong>{wanted.name}: </strong>{wanted.message} {wanted.upgrade && <Button size="small" tone="line" onClick={onPlans}>See plans</Button>}</Note>}
      {mine.length > 0 && <Rows label="In your plan">{mine.map((one) => <Row key={one.model} title={one.label} sub={`${one.bestFor} · ${priceLine(one)}`} pressed={one.model === selected} onOpen={() => { setWanted(null); onPick(one.model); }}>{mark(one.model)}</Row>)}</Rows>}
      {others.length > 0 && <Rows label="More models">{others.map((one) => { const access = accessForCatalogModel(tier, one); return <Row key={one.model} title={one.name} sub={price(one.inUsdPer1M, one.outUsdPer1M)} onOpen={() => { if (access.allowed) { setWanted(null); onPick(one.model); } else setWanted({ name: one.name, message: one.tools ? access.message : "It cannot use tools, so a bot cannot work with it.", upgrade: Boolean(access.upgradeTo) }); }}>{access.allowed ? mark(one.model) : <span className="n-small n-grey">Not in your plan</span>}</Row>; })}</Rows>}
      {needle && !mine.length && !others.length && <Empty title="No model matches" />}
      <span className="n-small n-grey">Prices are in US dollars; a typical task is 4,000 tokens read and 1,000 written.{stale ? " They may be a little old." : ""}{missing ? " The full list is not available right now." : ""}</span>
    </div>
  );
}

type MediaField = "sttModel" | "ttsModel" | "visionModel" | "embeddingModel";
const size = (id: string) => EMBEDDING_MODELS[id]?.dimensions;
const MEDIA: Array<{ field: MediaField; title: string; sub: string; options: readonly string[]; usual: string }> = [
  { field: "sttModel", title: "Listening", sub: "Turns voice notes and calls into text", options: STT_MODELS, usual: DEFAULT_MEDIA_STT_MODEL },
  { field: "ttsModel", title: "Speaking", sub: "Reads replies aloud", options: TTS_MODELS, usual: DEFAULT_TTS_MODEL },
  { field: "visionModel", title: "Seeing", sub: "Reads pictures and scanned pages", options: VISION_MODELS, usual: DEFAULT_VISION_MODEL },
  // Another size would make everything stored so far unfindable.
  { field: "embeddingModel", title: "Finding", sub: "Looks things up in memory and files", options: Object.keys(EMBEDDING_MODELS).filter((id) => size(id) === size(DEFAULT_EMBEDDING_MODEL)), usual: DEFAULT_EMBEDDING_MODEL },
];
function Media({ spaceId, session, current }: Scope & { current: Partial<Record<MediaField, string | null | undefined>> }) {
  const { busy, error, act } = useAct();
  const [mine, setMine] = React.useState<Partial<Record<MediaField, string | null>>>({});
  return (
    <>
      <Rows>{MEDIA.map((row) => { const value = (row.field in mine ? mine[row.field] : current[row.field]) ?? row.usual; return (
        <Row key={row.field} title={row.title} sub={row.sub}><Select aria-label={row.title} value={value} disabled={Boolean(busy)} style={{ width: "auto", maxWidth: 190, minHeight: 38 }} onChange={(event) => { const next = event.target.value === row.usual ? null : event.target.value; void act(row.field, () => setMediaModel(spaceId, session, row.field, next), "Saved").then((ok) => { if (ok) setMine((now) => ({ ...now, [row.field]: next })); }); }}>
          {[...new Set([value, ...row.options.filter(offered)])].map((id) => <option key={id} value={id}>{modelName(id)}{id === row.usual ? " (usual)" : ""}</option>)}
        </Select></Row>); })}</Rows>
      {error && <Note tone="bad">{error}</Note>}
    </>
  );
}
