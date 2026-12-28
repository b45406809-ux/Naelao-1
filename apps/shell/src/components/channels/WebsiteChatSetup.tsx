"use client";
import { API_URL } from "@/lib/api/core";
import * as React from "react";

/** D12.M8: which sites may show the chat button, and the two lines to paste into them. */
export function WebsiteChatSetup({ widgetId, origins, busy, onSave }: {
  widgetId: string | undefined; origins: string[]; busy: boolean; onSave: (origins: string[]) => void;
}) {
  const [text, setText] = React.useState(origins.join("\n"));
  React.useEffect(() => { setText(origins.join("\n")); }, [origins.join("\n")]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = text.split(/\s+/).filter(Boolean);
  const host = typeof window === "undefined" ? "" : window.location.origin;
  const snippet = widgetId
    ? `<script src="${host}/widget/naelao-chat.js"></script>\n<naelao-chat widget-id="${widgetId}" api-url="${API_URL}"></naelao-chat>`
    : "";
  return (
    <div style={{ marginTop: 9 }}>
      <label htmlFor="website-chat-origins" style={{ fontSize: 11.5, color: "var(--text2)", display: "block", marginBottom: 4 }}>
        Your website addresses, one per line
      </label>
      <textarea id="website-chat-origins" className="search-bar" style={{ width: "100%", minHeight: 56 }} value={text}
        placeholder="https://www.example.com" onChange={(event) => setText(event.target.value)} />
      <button type="button" className="btn-primary" style={{ marginTop: 6 }} disabled={busy || !list.length} onClick={() => onSave(list)}>
        {widgetId ? "Save addresses" : "Turn on website chat"}
      </button>
      {snippet && (
        <>
          <p style={{ fontSize: 11.5, color: "var(--text3)", margin: "10px 0 4px" }}>
            Paste this just before the end of your page. Choose a customer handler below, or messages wait for you to review.
          </p>
          <pre aria-label="Website chat code" style={{ fontSize: 11, whiteSpace: "pre-wrap", wordBreak: "break-all", color: "var(--text2)" }}>{snippet}</pre>
        </>
      )}
    </div>
  );
}
