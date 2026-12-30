"use client";

import type { PanelProps } from "./registry";
import { ComingUp } from "./work/board";

export default function Today({ spaceId, session, small }: PanelProps) {
  return <ComingUp spaceId={spaceId} session={session} small={small} />;
}
