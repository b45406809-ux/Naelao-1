import * as React from "react";

// D22.W8: the conversation list shell. Chat.tsx owns the rows and the scroll/mention effects; this wrapper owns the
// landmark (role="log") and the class/ref contract that those effects and the live CSS depend on. The markup is
// identical to the inline version it replaces, so no behaviour changes.
export const ChatMessageList = React.forwardRef<HTMLDivElement, { children?: React.ReactNode }>(function ChatMessageList(
  { children },
  ref,
) {
  return (
    <div ref={ref} className="chat-area lpc-list" role="log" aria-live="off" aria-relevant="additions" aria-label="Conversation">
      {children}
    </div>
  );
});
