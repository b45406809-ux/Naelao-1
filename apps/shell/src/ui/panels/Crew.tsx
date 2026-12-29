"use client";

import { PanelHead } from "../kit";
import type { PanelProps } from "./registry";
import { CrewShort, CrewTable } from "./work/board";

export default function Crew({ small }: PanelProps) {
  return <><PanelHead title="Crew right now" />{small ? <CrewShort /> : <div style={{ marginTop: 12, flex: 1, display: "flex", flexDirection: "column" }}><CrewTable /></div>}</>;
}
