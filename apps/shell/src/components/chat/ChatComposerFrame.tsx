import * as React from "react";

// D22.W8: the composer wrapper below the message list. Chat.tsx supplies the dock, notices and disclaimer as
// children; this owns the `chat-input-area` landmark class that the live CSS keys on.
export function ChatComposerFrame({ children }: { children?: React.ReactNode }) {
  return <div className="chat-input-area">{children}</div>;
}
