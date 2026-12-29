"use client";

import type { PanelProps } from "./registry";
import { FinishedList } from "./work/board";

export default function Finished({ bot, small }: PanelProps) {
  return <FinishedList bot={bot} small={small} />;
}
