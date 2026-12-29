"use client";

import { PanelHead } from "../kit";
import type { PanelProps } from "./registry";
import { WeekNumbers } from "./work/board";

export default function Week({ spaceId, session, small }: PanelProps) {
  return <><PanelHead title="This week" /><WeekNumbers spaceId={spaceId} session={session} short={small} /></>;
}
