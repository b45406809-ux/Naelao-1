"use client";

import * as React from "react";
import { Button, FormInput, FormSelect } from "@naelao/ui";
import {
  assistantMailApi,
  assistantMailAttachment,
  listProjects,
  type AssistantMailAttachment,
  type AssistantMailMessage,
  type Project,
  type SessionCredentials,
} from "@/lib/api";
import {
  assistantInboxMessages,
  sortUnifiedInboxMessages,
  type UnifiedInboxMessage,
} from "@/lib/unified-inbox";

type SourcePage = {
  data: AssistantMailMessage[];
  next_cursor: string | null;
};
type MessageDetail = {
  key: string;
  body: string;
  assistantAttachments: AssistantMailAttachment[];
};

export function UnifiedInboxSearchPanel({
  spaceId,
  session,
}: {
  spaceId: string;
  session: SessionCredentials;
}) {
  const [projects, setProjects] = React.useState<Project[]>([]);
  const [projectId, setProjectId] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [submittedQuery, setSubmittedQuery] = React.useState("");
  const [searched, setSearched] = React.useState(false);
  const [assistantMessages, setAssistantMessages] = React.useState<UnifiedInboxMessage[]>([]);
  const [assistantCursor, setAssistantCursor] = React.useState<string | null>(null);
  const [assistantError, setAssistantError] = React.useState("");
  const [setupError, setSetupError] = React.useState("");
  const [assistantBusy, setAssistantBusy] = React.useState(false);
  const [detailBusy, setDetailBusy] = React.useState(false);
  const [selected, setSelected] = React.useState<UnifiedInboxMessage | null>(null);
  const [detail, setDetail] = React.useState<MessageDetail | null>(null);
  const [detailError, setDetailError] = React.useState("");
  const [attachmentBusy, setAttachmentBusy] = React.useState("");
  const epoch = React.useRef(0);

  const mailboxId = projectId ? `project:${projectId}` : `space:${spaceId}`;

  React.useEffect(() => {
    let live = true;
    setSetupError("");
    setProjects([]);
    setProjectId("");
    clearResults();
    listProjects(spaceId, session)
      .then((list) => { if (live) setProjects(list); })
      .catch((failure) => { if (live) setSetupError(failure instanceof Error ? failure.message : "The assistant list is unavailable"); });
    return () => {
      live = false;
      epoch.current++;
    };
  }, [spaceId, session]);

  function clearResults() {
    epoch.current++;
    setSubmittedQuery("");
    setSearched(false);
    setAssistantMessages([]);
    setAssistantCursor(null);
    setAssistantError("");
    setAssistantBusy(false);
    setDetailBusy(false);
    setAttachmentBusy("");
    setSelected(null);
    setDetail(null);
    setDetailError("");
  }

  function changeProject(nextProjectId: string) {
    clearResults();
    setProjectId(nextProjectId);
  }

  async function search(event?: React.FormEvent) {
    event?.preventDefault();
    const requestEpoch = ++epoch.current;
    const searchText = query.trim();
    setSearched(true);
    setSubmittedQuery(searchText);
    setAssistantMessages([]);
    setAssistantCursor(null);
    setAssistantError("");
    setSelected(null);
    setDetail(null);
    setDetailError("");
    setAssistantBusy(true);

    try {
      const page = await assistantMailApi<SourcePage>(spaceId, session, {
        action: "messages",
        ...(projectId ? { projectId } : {}),
        query: searchText,
      });
      if (requestEpoch !== epoch.current) return;
      setAssistantMessages(assistantInboxMessages(page.data, mailboxId));
      setAssistantCursor(page.next_cursor);
    } catch (failure) {
      if (requestEpoch === epoch.current)
        setAssistantError(failure instanceof Error ? failure.message : "Assistant inbox search failed");
    } finally {
      if (requestEpoch === epoch.current) setAssistantBusy(false);
    }
  }

  async function loadMore() {
    if (!assistantCursor || assistantBusy) return;
    const requestEpoch = epoch.current;
    setAssistantBusy(true);
    setAssistantError("");
    try {
      const page = await assistantMailApi<SourcePage>(spaceId, session, {
        action: "messages",
        ...(projectId ? { projectId } : {}),
        query: submittedQuery,
        cursor: assistantCursor,
      });
      if (requestEpoch !== epoch.current) return;
      setAssistantMessages((current) => {
        const known = new Set(current.map((message) => message.key));
        return [
          ...current,
          ...assistantInboxMessages(page.data, mailboxId).filter(
            (message) => !known.has(message.key)
          ),
        ];
      });
      setAssistantCursor(page.next_cursor);
    } catch (failure) {
      if (requestEpoch === epoch.current)
        setAssistantError(failure instanceof Error ? failure.message : "Assistant inbox page failed");
    } finally {
      if (requestEpoch === epoch.current) setAssistantBusy(false);
    }
  }

  async function readMessage(message: UnifiedInboxMessage) {
    const requestEpoch = epoch.current;
    setSelected(message);
    setDetail(null);
    setDetailError("");
    setDetailBusy(true);
    try {
      const response = await assistantMailApi<{
        body?: { text?: string; attachments?: AssistantMailAttachment[] };
      }>(spaceId, session, {
        action: "message",
        ...(projectId ? { projectId } : {}),
        id: message.messageId,
      });
      if (requestEpoch !== epoch.current) return;
      setDetail({
        key: message.key,
        body: response.body?.text ?? "",
        assistantAttachments: Array.isArray(response.body?.attachments)
          ? response.body.attachments
          : [],
      });
    } catch (failure) {
      if (requestEpoch === epoch.current)
        setDetailError(
          failure instanceof Error ? failure.message : "Message is unavailable"
        );
    } finally {
      if (requestEpoch === epoch.current) setDetailBusy(false);
    }
  }

  async function downloadAssistantAttachment(attachment: AssistantMailAttachment) {
    if (!selected) return;
    const attachmentEpoch = epoch.current;
    setAttachmentBusy(attachment.id);
    setDetailError("");
    try {
      const blob = await assistantMailAttachment(spaceId, session, {
        messageId: selected.messageId,
        attachmentId: attachment.id,
        ...(projectId ? { projectId } : {}),
      });
      if (attachmentEpoch !== epoch.current) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = attachment.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (failure) {
      setDetailError(
        failure instanceof Error ? failure.message : "Attachment is unavailable"
      );
    } finally {
      setAttachmentBusy("");
    }
  }

  const results = sortUnifiedInboxMessages(assistantMessages);

  return (
    <section className="settings-section">
      <h3>Search the assistant inbox</h3>
      {setupError && <p role="status">{setupError}</p>}
      <div style={{ display: "grid", gap: 8, maxWidth: 620 }}>
        <FormSelect
          aria-label="Assistant mailbox"
          value={projectId}
          onChange={(event) => changeProject(event.target.value)}
        >
          <option value="">Space assistant</option>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name} assistant
            </option>
          ))}
        </FormSelect>
        <form
          style={{ display: "flex", gap: 8 }}
          onSubmit={(event) => void search(event)}
        >
          <FormInput
            aria-label="Search the assistant inbox"
            placeholder="Search messages, or leave empty to list recent mail"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Button size="sm" type="submit" disabled={assistantBusy}>
            {assistantBusy ? "Searching…" : "Search"}
          </Button>
        </form>
      </div>
      <div style={{ display: "grid", gap: 4, marginTop: 12 }}>
        {results.map((message) => (
          <button
            key={message.key}
            type="button"
            onClick={() => void readMessage(message)}
            disabled={detailBusy}
            style={{ textAlign: "left", padding: 8 }}
          >
            <span className="settings-row-label">{message.subject}</span>
            <span className="settings-row-sub" style={{ display: "block" }}>
              {message.sender || "Unknown sender"}
              {message.createdAt ? ` · ${message.createdAt}` : ""}
            </span>
          </button>
        ))}
        {assistantError && <p role="status">{assistantError}</p>}
        {!results.length && searched && !assistantBusy && !assistantError && (
          <p className="settings-row-sub">No matching messages.</p>
        )}
      </div>
      {assistantCursor && (
        <div style={{ marginTop: 8 }}>
          <Button size="sm" disabled={assistantBusy} onClick={() => void loadMore()}>
            {assistantBusy ? "Loading…" : "More results"}
          </Button>
        </div>
      )}
      {selected && (
        <div className="settings-block" style={{ marginTop: 12 }}>
          <div className="settings-row-label">{selected.subject}</div>
          {detailBusy && <p className="settings-row-sub">Loading message…</p>}
          {detailError && <p role="status">{detailError}</p>}
          {detail?.key === selected.key && (
            <>
              <pre style={{ maxHeight: 320, overflow: "auto", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                {detail.body}
              </pre>
              {detail.assistantAttachments.map((attachment) => (
                <div key={attachment.id} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <span>{attachment.filename}</span>
                  <Button
                    size="sm"
                    disabled={attachmentBusy === attachment.id}
                    onClick={() => void downloadAssistantAttachment(attachment)}
                  >
                    {attachmentBusy === attachment.id ? "Retrieving…" : "Download"}
                  </Button>
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </section>
  );
}
