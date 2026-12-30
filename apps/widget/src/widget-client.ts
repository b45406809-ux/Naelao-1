/** The widget's side of the public website-chat API: a visitor token kept in this browser, send, and poll. */
export interface ChatLine { id: string; role: "user" | "assistant"; content: string }
export interface Update { added: ChatLine[]; replied: boolean; held: boolean }
interface Listing { held?: boolean; messages?: Array<{ id: string; role: ChatLine["role"]; text: string }> }

export class WidgetClient {
  private token = "";
  /** Whether this browser has chatted here before, so there is history worth asking for. */
  returning = false;

  constructor(private apiUrl: string, private widgetId: string, private storageKey: string,
    private request: typeof fetch = (...args) => fetch(...args),
    /** Shows Naelao's bot-check frame at this address and resolves with its answer. */
    private solve?: (frameUrl: string) => Promise<string>) {
    try { this.token = localStorage.getItem(storageKey) ?? ""; } catch { /* storage blocked */ }
    this.returning = !!this.token;
  }

  private call(path: string, init: RequestInit = {}): Promise<Response> {
    return this.request(`${this.apiUrl}/v1/widget/${encodeURIComponent(this.widgetId)}/${path}`, {
      ...init, headers: { "content-type": "application/json", ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) },
    });
  }

  private renewing: Promise<void> | null = null;

  /** One renewal at a time: a send and the background refresh must not each show their own bot check. */
  private renew(): Promise<void> {
    return (this.renewing ??= this.fetchToken().finally(() => { this.renewing = null; }));
  }

  private async fetchToken(): Promise<void> {
    let response = await this.call("session", { method: "POST" });
    if (response.status === 403 && this.solve && ((await response.clone().json().catch(() => ({}))) as { error_code?: string }).error_code === "challenge_required") {
      const turnstile = await this.solve(`${this.apiUrl}/v1/widget/${encodeURIComponent(this.widgetId)}/challenge?origin=${encodeURIComponent(location.origin)}`);
      response = await this.call("session", { method: "POST", body: JSON.stringify({ turnstile }) });
    }
    if (!response.ok) throw new Error(response.status === 403 ? "This chat is not allowed on this website." : "The chat is unavailable right now.");
    this.token = ((await response.json()) as { token: string }).token;
    try { localStorage.setItem(this.storageKey, this.token); } catch { /* storage blocked */ }
  }

  /** One authorised call, renewing an expired token once. */
  private async authorised(path: string, init?: RequestInit): Promise<Response> {
    if (!this.token) await this.renew();
    let response = await this.call(path, init);
    if (response.status === 401) { await this.renew(); response = await this.call(path, init); }
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { message?: string };
      throw new Error(body.message ?? "The chat is unavailable right now.");
    }
    return response;
  }

  async send(id: string, text: string): Promise<void> {
    await this.authorised("messages", { method: "POST", body: JSON.stringify({ id, text }) });
  }

  private seen = new Set<string>();
  private first = true;

  /** New lines for the log. The first call restores history; later ones add only replies, since the
   *  visitor's own lines are already on screen. `replied` is true when a new reply arrived. */
  async poll(shown: Set<string>): Promise<Update> {
    return this.take(shown, await (await this.authorised("messages")).json() as Listing);
  }

  /** The same updates over one open request, as they happen. Returns when `done` accepts one or the server
   *  ends the stream; throws if the connection drops. */
  async stream(shown: Set<string>, done: (update: Update) => boolean, signal?: AbortSignal): Promise<void> {
    const body = (await this.authorised("stream", signal ? { signal } : undefined)).body;
    if (!body) throw new Error("The chat is unavailable right now.");
    const reader = body.getReader(), decoder = new TextDecoder();
    let text = "";
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return;
        text += decoder.decode(chunk.value, { stream: true });
        const events = text.split("\n\n");
        text = events.pop()!;
        for (const event of events) {
          if (event.startsWith("data: ") && done(this.take(shown, JSON.parse(event.slice(6)) as Listing))) return;
        }
      }
    } finally { void reader.cancel().catch(() => undefined); }
  }

  private take(shown: Set<string>, data: Listing): Update {
    const history = this.first && shown.size === 0;
    this.first = false;
    const added: ChatLine[] = [];
    for (const line of data.messages ?? []) {
      if (this.seen.has(line.id)) continue;
      this.seen.add(line.id);
      if (history || line.role === "assistant") added.push({ id: line.id, role: line.role, content: line.text });
    }
    return { added, replied: added.some((line) => line.role === "assistant"), held: data.held === true };
  }
}
