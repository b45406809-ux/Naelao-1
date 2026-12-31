"use client";

// 11.G5: the public status page. No sign-in.

import * as React from "react";
import { StatusView, type StatusData } from "./view";

export default function StatusPage() {
  const [data, setData] = React.useState<StatusData | null>(null);
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    let live = true;
    const load = () => fetch("/api/naelao/v1/status")
      .then((response) => { if (!response.ok) throw new Error(String(response.status)); return response.json(); })
      .then((value) => { if (live) { setData(value as StatusData); setFailed(false); } })
      // Old data would read as current, so drop it.
      .catch(() => { if (live) { setData(null); setFailed(true); } });
    void load();
    const timer = window.setInterval(() => void load(), 60_000);
    return () => { live = false; window.clearInterval(timer); };
  }, []);
  return <StatusView data={data} failed={failed} />;
}
