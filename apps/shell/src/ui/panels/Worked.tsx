"use client";

import { PanelHead } from "../kit";
import type { PanelProps } from "./registry";
import { WorkedWhen } from "./work/board";

export default function Worked({ small }: PanelProps) {
  return <><PanelHead title="Who worked when" /><WorkedWhen small={small} /></>;
}
