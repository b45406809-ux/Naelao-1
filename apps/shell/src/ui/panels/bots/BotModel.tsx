"use client";

// The model a bot runs on, with what it costs. Only its owner or a Space admin can change it.

import { t } from "@/lib/i18n/screens/bots";
import * as React from "react";
import type { Project } from "@/lib/api";
import { getBotModel, priceLine, setBotModel } from "@/lib/bot-model";
import { useModelCatalog } from "@/lib/model-catalog";
import { Field, Note, Select, useLoad } from "../../kit";
import { useShell } from "../../shell/ShellData";
import { useAct, useRights, type Scope } from "./parts";

export function BotModel({ spaceId, session, bot }: Scope & { bot: Project }) {
  const { admin, mine } = useRights(bot);
  const { manifest } = useShell();
  const { catalog } = useModelCatalog(session, spaceId);
  const { data, error, setData } = useLoad(async () => ({ model: await getBotModel(spaceId, bot.id, session) }), [spaceId, bot.id]);
  const { busy, error: failed, act } = useAct();
  if (error) return <Note tone="bad">{t("bots.model.fail", { name: bot.name })}</Note>;
  if (!data || !catalog) return null;
  const choices = catalog.plan_models;
  const usual = manifest?.model ?? catalog.default_model;
  const used = choices.find((one) => one.model === (data.model ?? usual));
  const label = (id: string) => choices.find((one) => one.model === id)?.label ?? id.split("/").pop();
  return (
    <div className="n-stack" style={{ gap: 8 }}>
      <Field label={t("bots.model")} hint={used ? `${priceLine(used)}.` : t("bots.model.noPrice")}>
        <Select value={data.model ?? ""} disabled={!(admin || mine) || Boolean(busy)}
          onChange={(event) => { const model = event.target.value || null; void act("model", async () => { await setBotModel(spaceId, bot.id, model, session); setData({ model }); }, t("bots.saved")); }}>
          <option value="">{t("bots.model.usual", { model: String(label(usual)) })}</option>
          {choices.map((one) => <option key={one.model} value={one.model}>{one.label}</option>)}
          {data.model && !choices.some((one) => one.model === data.model) && <option value={data.model}>{t("bots.model.notInPlan", { model: String(label(data.model)) })}</option>}
        </Select>
      </Field>
      {catalog.plan_tier === "free" && data.model && !choices.some((one) => one.model === data.model) && <Note tone="warn">{t("bots.model.usesDefault")}</Note>}
      {failed && <Note tone="bad">{failed}</Note>}
    </div>
  );
}
