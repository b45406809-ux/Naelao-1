// TypeScript client SDK — typed methods, JWT refresh, retries with idempotency keys

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 250;
const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "PUT", "DELETE", "OPTIONS"]);
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface NaelaoClientConfig {
  baseUrl: string;
  apiKey?: string;
  jwt?: string;
  onTokenExpired?: () => Promise<string>; // refresh callback
  /** Per-attempt timeout in milliseconds. Default 30 000. */
  timeoutMs?: number;
  /** Retries for retryable requests (idempotent methods, or any request with an idempotency key). Default 3. */
  maxRetries?: number;
  /** Base delay for exponential backoff with jitter. Default 250 ms. */
  retryBaseDelayMs?: number;
}

/** Per-call options. `idempotencyKey` makes a non-idempotent method retryable; the same key is sent on every attempt. */
export interface RequestOptions {
  idempotencyKey?: string;
  signal?: AbortSignal;
}

export interface ApiResponse<T> {
  data: T;
  error?: never;
}

export interface ApiError {
  data?: never;
  error: { error_code: string; message: string; request_id?: string };
  status: number;
}

export type ApiResult<T> = ApiResponse<T> | ApiError;

// ── Plan classes ─────────────────────────────────────────────────────────────

export interface TemplateBillingInput { classId: string; shownPlans: string[]; markupPct: number; defaultPlan?: string }

export interface PlanClassSummary {
  id: string;
  name: string;
  description: string;
  /** Ordered lowest to highest. Each plan: level (id), name, naelaoMonthlyUsd, includedCredits, modelCatalog, maxEffort, capacity, windows. */
  plans: Array<{ level: string; name: string; naelaoMonthlyUsd: number; includedCredits: number } & Record<string, unknown>>;
  archived: boolean;
  revision: number;
  source: "seed" | "stored";
}

export interface TemplatePlanOffer {
  level: string; name: string; retailMonthlyUsd: number; naelaoMonthlyUsd: number; builderMonthlyUsd: number;
  includedCredits: number; isDefault: boolean;
}

export interface TemplateBillingPreview {
  billing: Required<TemplateBillingInput>;
  plan_class: { id: string; name: string; description: string };
  offers: Array<TemplatePlanOffer & Record<string, unknown>>;
}

// ── Space types ──────────────────────────────────────────────────────────────

export interface Space {
  id: string;
  name: string;
  status: string;
  space_type_id: string;
  created_at: string;
}

export interface Session {
  id: string;
  space_id: string;
  status: "active" | "ended";
  created_at: string;
}

/** Public bot shape. Internally, project means bot; legacy `id` and `project_id` remain available. */
export interface Bot {
  id: string;
  bot_id?: string;
  project_id?: string;
  space_id?: string;
  name?: string;
  [key: string]: unknown;
}

/** Public chat shape. `thread_id` and `project_id` are retained as compatibility aliases. */
export interface Chat {
  id: string;
  chat_id?: string;
  thread_id?: string;
  bot_id?: string;
  project_id?: string;
  space_id?: string;
  session_id?: string | null;
  [key: string]: unknown;
}

export interface GroupMemberSummary {
  bot_id: string;
  role: "host" | "guest";
  status: "pending" | "accepted" | "declined" | "removed";
  accepted_preset?: "read_only" | "shared_files" | "edit_named_target" | "full" | null;
  accepted_target?: string | null;
}

export type GroupBoardTaskStatus = "open" | "claimed" | "submitted" | "accepted" | "revision_requested" | "rejected";

export interface GroupBoardTask {
  task_id: string;
  title: string;
  description: string;
  status: GroupBoardTaskStatus;
  created_by_bot_id: string;
  claimed_by_bot_id: string | null;
  submission: string | null;
  review_decision: "accepted" | "revision_requested" | "rejected" | null;
  review_notes: string | null;
  created_at: string;
  updated_at: string;
  votes?: Array<{ vote: "approve" | "reject" }>;
}

export interface Message {
  id: string;
  session_id: string;
  role: "user" | "assistant";
  content: string;
  created_at: string;
}

// ── Main client ──────────────────────────────────────────────────────────────

export class NaelaoClient {
  private jwt: string | undefined;

  constructor(private readonly config: NaelaoClientConfig) {
    this.jwt = config.jwt;
  }

  // Spaces
  readonly spaces = {
    list: () => this.get<Space[]>("/v1/spaces"),
    get: (spaceId: string) => this.get<Space>(`/v1/spaces/${encodeURIComponent(spaceId)}`),
    create: (params: { name: string; space_type_id: string; config?: Record<string, unknown> }) =>
      this.post<Space>("/v1/spaces", params),
    delete: (spaceId: string) => this.delete<{ deleted: boolean }>(`/v1/spaces/${encodeURIComponent(spaceId)}`),
  };

  // Bots and chats are the public names for the existing project/thread resources.
  readonly bots = {
    list: (spaceId: string, query?: Record<string, string | number | boolean>) =>
      this.get<Bot[]>(this.withQuery(`/v1/spaces/${encodeURIComponent(spaceId)}/bots`, query)),
    get: (spaceId: string, botId: string, query?: Record<string, string | number | boolean>) =>
      this.get<Bot>(this.withQuery(`/v1/spaces/${encodeURIComponent(spaceId)}/bots/${encodeURIComponent(botId)}`, query)),
    update: (spaceId: string, botId: string, patch: Record<string, unknown>) =>
      this.patch<Bot>(`/v1/spaces/${encodeURIComponent(spaceId)}/bots/${encodeURIComponent(botId)}`, patch),
  };

  readonly chats = {
    list: (spaceId: string, botId: string, query?: Record<string, string | number | boolean>) =>
      this.get<Chat[]>(this.withQuery(`/v1/spaces/${encodeURIComponent(spaceId)}/bots/${encodeURIComponent(botId)}/chats`, query)),
    get: (spaceId: string, botId: string, chatId: string, query?: Record<string, string | number | boolean>) =>
      this.get<Chat>(this.withQuery(`/v1/spaces/${encodeURIComponent(spaceId)}/bots/${encodeURIComponent(botId)}/chats/${encodeURIComponent(chatId)}`, query)),
    /** A new private chat with a bot you own. */
    create: async (spaceId: string, botId: string, input: { title?: string } = {}): Promise<ApiResult<Chat>> => {
      const result = await this.post<Chat>(`/v1/spaces/${encodeURIComponent(spaceId)}/threads`, { ...input, project_id: botId });
      if (result.error) return result;
      return { data: { ...result.data, chat_id: result.data.id, bot_id: botId } };
    },
    /** Empty until the first message is sent. */
    messages: async (spaceId: string, botId: string, chatId: string): Promise<ApiResult<Message[]>> => {
      const chat = await this.chats.get(spaceId, botId, chatId);
      if (chat.error) return { error: chat.error, status: chat.status };
      if (!chat.data.session_id) return { data: [] };
      return this.messages.list(spaceId, chat.data.session_id);
    },
    /** `idempotencyKey` covers the message itself, not the first-message session setup. */
    send: async (spaceId: string, botId: string, chatId: string, content: string, options?: RequestOptions): Promise<ApiResult<Message>> => {
      const chat = await this.chats.get(spaceId, botId, chatId);
      if (chat.error) return { error: chat.error, status: chat.status };
      let sessionId = chat.data.session_id;
      if (!sessionId) {
        const session = await this.post<Session>(`/v1/spaces/${encodeURIComponent(spaceId)}/sessions`, { thread_id: chatId });
        if (session.error) return { error: session.error, status: session.status };
        sessionId = session.data.id;
      }
      return this.messages.send(spaceId, sessionId, content, options);
    },
  };

  /** Convenience methods for the current group conversation. Space/owner membership is
   * rechecked by each existing server endpoint; a chat ID alone never grants access. */
  readonly group = {
    read: async (spaceId: string, botId: string, chatId: string): Promise<ApiResult<{ chat: Chat; messages: Message[] }>> => {
      const result = await this.chats.get(spaceId, botId, chatId);
      if (result.error) return { error: result.error, status: result.status };
      const sessionId = result.data.session_id;
      if (!sessionId) return { data: { chat: result.data, messages: [] } };
      const messages = await this.messages.list(spaceId, sessionId);
      if (messages.error) return { error: messages.error, status: messages.status };
      return { data: { chat: result.data, messages: messages.data } };
    },
    post: async (spaceId: string, botId: string, chatId: string, content: string): Promise<ApiResult<Message>> => {
      const result = await this.chats.get(spaceId, botId, chatId);
      if (result.error) return { error: result.error, status: result.status };
      if (!result.data.session_id) return { status: 409, error: { error_code: "chat_session_unavailable", message: "This chat has no message session" } };
      return this.messages.send(spaceId, result.data.session_id, content);
    },
    members: async (spaceId: string, chatId: string): Promise<ApiResult<GroupMemberSummary[]>> => {
      const result = await this.get<Array<Record<string, unknown>>>(
        `/v1/spaces/${encodeURIComponent(spaceId)}/groups/${encodeURIComponent(chatId)}/members`
      );
      if (result.error) return { error: result.error, status: result.status };
      return { data: result.data.flatMap((row): GroupMemberSummary[] => {
        if (typeof row.member_bot_id !== "string" || !["host", "guest"].includes(String(row.role))
          || !["pending", "accepted", "declined", "removed"].includes(String(row.status))) return [];
        const preset = row.accepted_preset;
        const accepted_preset: GroupMemberSummary["accepted_preset"] = ["read_only", "shared_files", "edit_named_target", "full"].includes(String(preset))
          ? preset as NonNullable<GroupMemberSummary["accepted_preset"]> : null;
        return [{ bot_id: row.member_bot_id, role: row.role as GroupMemberSummary["role"], status: row.status as GroupMemberSummary["status"],
          accepted_preset, accepted_target: typeof row.accepted_target === "string" ? row.accepted_target : null }];
      }) };
    },
    board: {
      list: (spaceId: string, botId: string, chatId: string) =>
        this.get<GroupBoardTask[]>(this.withQuery(`/v1/spaces/${encodeURIComponent(spaceId)}/groups/${encodeURIComponent(chatId)}/board`, { bot_id: botId })),
      create: (spaceId: string, botId: string, chatId: string, input: { title: string; description?: string }) =>
        this.post<GroupBoardTask>(`/v1/spaces/${encodeURIComponent(spaceId)}/groups/${encodeURIComponent(chatId)}/board`, { bot_id: botId, ...input }),
      claim: (spaceId: string, botId: string, chatId: string, taskId: string) =>
        this.post<GroupBoardTask>(`/v1/spaces/${encodeURIComponent(spaceId)}/groups/${encodeURIComponent(chatId)}/board/${encodeURIComponent(taskId)}/claim`, { bot_id: botId }),
      submit: (spaceId: string, botId: string, chatId: string, taskId: string, content: string) =>
        this.post<GroupBoardTask>(`/v1/spaces/${encodeURIComponent(spaceId)}/groups/${encodeURIComponent(chatId)}/board/${encodeURIComponent(taskId)}/submit`, { bot_id: botId, content }),
      review: (spaceId: string, botId: string, chatId: string, taskId: string, decision: "accepted" | "revision_requested" | "rejected", notes?: string) =>
        this.post<GroupBoardTask>(`/v1/spaces/${encodeURIComponent(spaceId)}/groups/${encodeURIComponent(chatId)}/board/${encodeURIComponent(taskId)}/review`, { bot_id: botId, decision, ...(notes ? { notes } : {}) }),
      vote: (spaceId: string, botId: string, chatId: string, taskId: string, vote: "approve" | "reject") =>
        this.post<{ task_id: string; vote: "approve" | "reject"; votes: Array<{ vote: "approve" | "reject" }> }>(
          `/v1/spaces/${encodeURIComponent(spaceId)}/groups/${encodeURIComponent(chatId)}/board/${encodeURIComponent(taskId)}/vote`, { bot_id: botId, vote }),
    },
  };

  /** @deprecated Use `chats` (`chats.create`). Kept for one minor version. */
  readonly sessions = {
    list: (spaceId: string) => this.get<Session[]>(`/v1/spaces/${encodeURIComponent(spaceId)}/sessions`),
    create: (spaceId: string, params?: { end_user_id?: string }, options?: RequestOptions) =>
      this.post<Session>(`/v1/spaces/${encodeURIComponent(spaceId)}/sessions`, params ?? {}, options),
  };

  /** @deprecated Use `chats.messages` and `chats.send`. Kept for one minor version; `messages.stream` has no chat form yet. */
  readonly messages = {
    list: (spaceId: string, sessionId: string) =>
      this.get<Message[]>(`/v1/spaces/${encodeURIComponent(spaceId)}/sessions/${encodeURIComponent(sessionId)}/messages`),
    send: (spaceId: string, sessionId: string, content: string, options?: RequestOptions) =>
      this.post<Message>(`/v1/spaces/${encodeURIComponent(spaceId)}/sessions/${encodeURIComponent(sessionId)}/messages`, { content }, options),
    stream: (spaceId: string, sessionId: string, runId: string): EventSource => {
      const url = `${this.config.baseUrl}/v1/spaces/${encodeURIComponent(spaceId)}/sessions/${encodeURIComponent(sessionId)}/agent/runs/${encodeURIComponent(runId)}/stream`;
      if (typeof EventSource === "undefined") throw new Error("EventSource not available");
      return new EventSource(url);
    },
  };

  // API Keys
  readonly apiKeys = {
    list: () => this.get<{ id: string; name: string; scopes: string[]; created_at: string }[]>("/v1/builder/api-keys"),
    create: (params: { name: string; scopes?: string[]; expires_in_days?: number }) =>
      this.post<{ id: string; key: string; name: string }>("/v1/builder/api-keys", params),
    revoke: (keyId: string) => this.delete<{ revoked: boolean }>(`/v1/builder/api-keys/${encodeURIComponent(keyId)}`),
  };

  // Platform plan classes (usage billing). Readable with a dashboard session or a builder API key; editing is the operator's dashboard.
  /** The plan classes a template can choose from (archived ones included, flagged). */
  listPlanClasses() {
    return this.get<{ classes: PlanClassSummary[]; can_edit: boolean }>("/v1/platform/plan-classes");
  }

  /** Prices a template's billing declaration: priced offers with Naelao's and the builder's share of each plan. */
  previewTemplateBilling(billing: TemplateBillingInput) {
    return this.post<TemplateBillingPreview>("/v1/platform/plan-classes/preview", billing);
  }

  // ── HTTP helpers ─────────────────────────────────────────────────────────

  private async get<T>(path: string, options?: RequestOptions): Promise<ApiResult<T>> {
    return this.request<T>("GET", path, undefined, options);
  }

  private async post<T>(path: string, body: unknown, options?: RequestOptions): Promise<ApiResult<T>> {
    return this.request<T>("POST", path, body, options);
  }

  private async patch<T>(path: string, body: unknown, options?: RequestOptions): Promise<ApiResult<T>> {
    return this.request<T>("PATCH", path, body, options);
  }

  private async delete<T>(path: string, options?: RequestOptions): Promise<ApiResult<T>> {
    return this.request<T>("DELETE", path, undefined, options);
  }

  private async request<T>(method: string, path: string, body?: unknown, options?: RequestOptions): Promise<ApiResult<T>> {
    const retryable = IDEMPOTENT_METHODS.has(method) || options?.idempotencyKey !== undefined;
    const maxRetries = retryable ? Math.max(0, this.config.maxRetries ?? DEFAULT_MAX_RETRIES) : 0;
    let refreshed = false;

    for (let attempt = 0; ; attempt++) {
      const outcome = await this.attempt(method, path, body, options);

      if (outcome.kind === "response") {
        const { resp } = outcome;
        if (resp.status === 401 && this.config.onTokenExpired && this.jwt && !refreshed) {
          refreshed = true;
          this.jwt = await this.config.onTokenExpired();
          continue;
        }
        if (retryable && attempt < maxRetries && RETRYABLE_STATUSES.has(resp.status)) {
          await sleep(this.retryDelay(attempt, resp.headers.get("Retry-After")));
          continue;
        }
        return this.parseResponse<T>(resp);
      }

      if (retryable && attempt < maxRetries && outcome.retryable) {
        await sleep(this.retryDelay(attempt, null));
        continue;
      }
      return { status: outcome.status, error: { error_code: outcome.error_code, message: outcome.message } };
    }
  }

  /** One HTTP attempt with its own timeout. Network and timeout failures are returned, not thrown. */
  private async attempt(
    method: string,
    path: string,
    body: unknown,
    options?: RequestOptions,
  ): Promise<
    | { kind: "response"; resp: Response }
    | { kind: "failure"; status: number; error_code: string; message: string; retryable: boolean }
  > {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.jwt) {
      headers["Authorization"] = `Bearer ${this.jwt}`;
    } else if (this.config.apiKey) {
      headers["Authorization"] = `Bearer ${this.config.apiKey}`;
    }
    if (options?.idempotencyKey !== undefined) headers["Idempotency-Key"] = options.idempotencyKey;

    const init: RequestInit = { method, headers };
    if (body !== undefined) init.body = JSON.stringify(body);

    const controller = new AbortController();
    const timeoutMs = this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    const callerSignal = options?.signal;
    const onCallerAbort = () => controller.abort();
    if (callerSignal?.aborted) controller.abort();
    callerSignal?.addEventListener("abort", onCallerAbort);
    init.signal = controller.signal;

    try {
      const resp = await fetch(`${this.config.baseUrl}${path}`, init);
      return { kind: "response", resp };
    } catch {
      if (timedOut) return { kind: "failure", status: 408, error_code: "request_timeout", message: "Request timed out", retryable: true };
      if (callerSignal?.aborted) return { kind: "failure", status: 499, error_code: "request_aborted", message: "Request aborted", retryable: false };
      return { kind: "failure", status: 0, error_code: "network_error", message: "Network request failed", retryable: true };
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    }
  }

  /** Retry-After (seconds, capped at 60) wins; otherwise exponential backoff with full jitter. */
  private retryDelay(attempt: number, retryAfter: string | null): number {
    if (retryAfter !== null) {
      const seconds = Number(retryAfter);
      if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds, 60) * 1000;
    }
    const base = this.config.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
    return Math.floor(base * 2 ** attempt * (0.5 + Math.random() * 0.5));
  }

  private withQuery(path: string, query?: Record<string, string | number | boolean>): string {
    if (!query) return path;
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) params.set(key, String(value));
    const suffix = params.toString();
    return suffix ? `${path}?${suffix}` : path;
  }

  private async parseResponse<T>(resp: Response): Promise<ApiResult<T>> {
    const json = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
    if (!resp.ok) {
      const requestId = resp.headers.get("x-request-id") ?? (typeof json["request_id"] === "string" ? json["request_id"] : undefined);
      return {
        error: {
          error_code: typeof json["error_code"] === "string" ? json["error_code"] : "unknown",
          message: typeof json["message"] === "string" ? json["message"] : `HTTP ${resp.status}`,
          ...(requestId ? { request_id: requestId } : {}),
        },
        status: resp.status,
      };
    }
    const data = (json["data"] ?? json) as T;
    return { data };
  }

  // Update JWT (e.g., after manual refresh)
  setJwt(jwt: string): void {
    this.jwt = jwt;
  }
}

export function createClient(config: NaelaoClientConfig): NaelaoClient {
  return new NaelaoClient(config);
}
