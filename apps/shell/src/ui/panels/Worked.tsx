"use client";

import { t } from "@/lib/i18n/screens/panels-b";
import { PanelHead } from "../kit";
import type { PanelProps } from "./registry";
import { WorkedWhen } from "./work/board";

export default function Worked({ small }: PanelProps) {
  return <><PanelHead title={t("panelsB.worked.title")} /><WorkedWhen small={small} /></>;
}
