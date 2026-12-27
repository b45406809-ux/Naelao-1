"use client";
import * as React from "react";

export function ContainerTerminalCanvas({ lines }: { lines: string[] }) {
  const end = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => end.current?.scrollIntoView({ block: "end" }), [lines]);
  return <section className="terminal-canvas" data-testid="container-terminal-canvas" aria-label="Container terminal">
    <pre>{lines.length ? lines.join("\n") : "$ No output yet. Commands your bot runs show here."}</pre><div ref={end} />
  </section>;
}
