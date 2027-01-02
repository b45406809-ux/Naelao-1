/** Saved Gmail drafts must be resolved before their send is approved and again before dispatch. */
export interface ConnectedDraftApproval {
  recipient: string;
  subject: string;
  body: string;
}

export function connectedDraftCallKey(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(connectedDraftCallKey).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${connectedDraftCallKey(item)}`).join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
}

export function connectedDraftSendKey(value: unknown): string | undefined {
  const params = value && typeof value === "object" ? value as Record<string, unknown> : undefined;
  const send = params ? connectedDraftSend(params) : undefined;
  if (!send || !params) return undefined;
  const input = params.params ?? params.arguments ?? {};
  return JSON.stringify([send.server.toLowerCase(), "GMAIL_SEND_DRAFT", connectedDraftCallKey(input)]);
}

export function connectedDraftSend(params: Record<string, unknown>): { server: string; draftId: string } | undefined {
  const server = typeof params.server === "string" ? params.server.trim() : "";
  if (!server || String(params.tool ?? "").toUpperCase() !== "GMAIL_SEND_DRAFT") return undefined;
  const input = (params.params ?? params.arguments) as Record<string, unknown> | undefined;
  const draftId = input && (typeof input.draft_id === "string" ? input.draft_id : typeof input.id === "string" ? input.id : "");
  return draftId?.trim() ? { server, draftId: draftId.trim() } : undefined;
}

function decoded(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
    return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
  } catch { return undefined; }
}

/** Accept the stable fields exposed by connectors and the Gmail API's MIME payload shape. */
export function connectedDraftContent(value: unknown): Pick<ConnectedDraftApproval, "recipient" | "subject" | "body"> | undefined {
  const seen = new Set<object>();
  let recipient = "", subject = "", body = "";
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { for (const item of node) visit(item); return; }
    const record = node as Record<string, unknown>;
    const headers = Array.isArray(record.headers) ? record.headers : [];
    for (const raw of headers) {
      if (!raw || typeof raw !== "object") continue;
      const header = raw as Record<string, unknown>;
      const name = String(header.name ?? "").toLowerCase();
      const text = typeof header.value === "string" ? header.value : "";
      if (name === "to" && text) recipient ||= text;
      if (name === "subject" && text) subject ||= text;
    }
    for (const key of ["to", "recipient", "email"]) if (typeof record[key] === "string") recipient ||= record[key] as string;
    for (const key of ["subject", "title"]) if (typeof record[key] === "string") subject ||= record[key] as string;
    for (const key of ["text", "body", "body_text", "plain_text"]) {
      if (typeof record[key] === "string") body ||= record[key] as string;
      else if (record[key] && typeof record[key] === "object") visit(record[key]);
    }
    if (record.data && typeof record.data === "string") body ||= decoded(record.data) ?? "";
    for (const [key, child] of Object.entries(record)) if (key !== "body" && child && typeof child === "object") visit(child);
  };
  visit(value);
  if (!recipient.trim() || !body.trim()) return undefined;
  return { recipient: recipient.trim(), subject: subject.trim(), body: body.trim() };
}

export function connectedDraftApprovalText(draft: Pick<ConnectedDraftApproval, "recipient" | "subject" | "body">): Record<string, unknown> {
  return { draft_recipient: draft.recipient, draft_subject: draft.subject, draft_body: draft.body };
}
