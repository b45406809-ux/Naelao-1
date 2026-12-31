"use client";

import { PanelHead } from "../kit";
import type { PanelProps } from "./registry";
import { CrewShort, CrewTable } from "./work/board";
import { t } from "@/lib/i18n/screens/panels-a";

export default function Crew({ small }: PanelProps) {
  return <><PanelHead title={t("panelsA.crew.title")} />{small ? <CrewShort /> : <div style={{ marginTop: 12, flex: 1, display: "flex", flexDirection: "column" }}><CrewTable /></div>}</>;
}
