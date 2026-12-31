"use client";

import { t } from "@/lib/i18n/screens/panels-b";
import { PanelHead } from "../kit";
import type { PanelProps } from "./registry";
import { WeekNumbers } from "./work/board";

export default function Week({ spaceId, session, small }: PanelProps) {
  return <><PanelHead title={t("panelsB.week.title")} /><WeekNumbers spaceId={spaceId} session={session} short={small} /></>;
}
