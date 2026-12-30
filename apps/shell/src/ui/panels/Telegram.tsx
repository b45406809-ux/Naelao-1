"use client";

import * as React from "react";
import type { PanelProps } from "./registry";
import { OneChannel } from "./reach/channels/One";

export default function Telegram(props: PanelProps) {
  return <OneChannel {...props} id="telegram" />;
}
