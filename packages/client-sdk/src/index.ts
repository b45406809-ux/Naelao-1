// TypeScript client SDK — typed methods, JWT refresh, WebSocket events

export interface NaelaoClientConfig {
  baseUrl: string;
  apiKey?: string;
  jwt?: string;
  onTokenExpired?: () => Promise<string>; // refresh callback
}

export interface ApiResponse<T> {
  data: T;
  error?: never;
}

export interface ApiError {
  data?: never;
  error: { error_code: string; message: string };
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
    get: (spaceId: string) => this.get<Space>(`/v1/spaces/${spaceId}`),
    create: (params: { name: string; space_type_id: string; config?: Record<string, unknown> }) =>
      this.post<Space>("/v1/spaces", params),
    delete: (spaceId: string) => this.delete<{ deleted: boolean }>(`/v1/spaces/${spaceId}`),
  };

  // Bots and chats are the public names for the existing project/thread resources.
  // Session methods below intentionally remain: sessions describe run lifecycle, not chat identity.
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

  // Sessions
  readonly sessions = {
    list: (spaceId: string) => this.get<Session[]>(`/v1/spaces/${spaceId}/sessions`),
    create: (spaceId: string, params?: { end_user_id?: string }) =>
      this.post<Session>(`/v1/spaces/${spaceId}/sessions`, params ?? {}),
    end: (spaceId: string, sessionId: string) =>
      this.post<{ ended: boolean }>(`/v1/spaces/${spaceId}/sessions/${sessionId}/end`, {}),
  };

  // Messages
  readonly messages = {
    list: (spaceId: string, sessionId: string) =>
      this.get<Message[]>(`/v1/spaces/${spaceId}/sessions/${sessionId}/messages`),
    send: (spaceId: string, sessionId: string, content: string) =>
      this.post<Message>(`/v1/spaces/${spaceId}/sessions/${sessionId}/messages`, { content }),
    stream: (spaceId: string, sessionId: string, runId: string): EventSource => {
      const url = `${this.config.baseUrl}/v1/spaces/${spaceId}/sessions/${sessionId}/agent/runs/${runId}/stream`;
      if (typeof EventSource === "undefined") throw new Error("EventSource not available");
      return new EventSource(url);
    },
  };

  // API Keys
  readonly apiKeys = {
    list: () => this.get<{ id: string; name: string; scopes: string[]; created_at: string }[]>("/v1/api-keys"),
    create: (params: { name: string; scopes?: string[]; expires_in_days?: number }) =>
      this.post<{ id: string; key: string; name: string }>("/v1/api-keys", params),
    revoke: (keyId: string) => this.delete<{ revoked: boolean }>(`/v1/api-keys/${keyId}`),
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

  private async get<T>(path: string): Promise<ApiResult<T>> {
    return this.request<T>("GET", path);
  }

  private async post<T>(path: string, body: unknown): Promise<ApiResult<T>> {
    return this.request<T>("POST", path, body);
  }

  private async patch<T>(path: string, body: unknown): Promise<ApiResult<T>> {
    return this.request<T>("PATCH", path, body);
  }

  private async delete<T>(path: string): Promise<ApiResult<T>> {
    return this.request<T>("DELETE", path);
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<ApiResult<T>> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.jwt) {
      headers["Authorization"] = `Bearer ${this.jwt}`;
    } else if (this.config.apiKey) {
      headers["Authorization"] = `Bearer ${this.config.apiKey}`;
    }

    const makeInit = (hdrs: Record<string, string>): RequestInit => {
      const init: RequestInit = { method, headers: hdrs };
      if (body !== undefined) init.body = JSON.stringify(body);
      return init;
    };

    const resp = await fetch(`${this.config.baseUrl}${path}`, makeInit(headers));

    // Handle 401 with JWT refresh
    if (resp.status === 401 && this.config.onTokenExpired && this.jwt) {
      const newToken = await this.config.onTokenExpired();
      this.jwt = newToken;
      headers["Authorization"] = `Bearer ${newToken}`;
      const retryResp = await fetch(`${this.config.baseUrl}${path}`, makeInit(headers));
      return this.parseResponse<T>(retryResp);
    }

    return this.parseResponse<T>(resp);
  }

  private withQuery(path: string, query?: Record<string, string | number | boolean>): string {
    if (!query) return path;
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) params.set(key, String(value));
    const suffix = params.toString();
    return suffix ? `${path}?${suffix}` : path;
  }

  private async parseResponse<T>(resp: Response): Promise<ApiResult<T>> {
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return {
        error: {
          error_code: (json as Record<string, string>)["error_code"] ?? "unknown",
          message: (json as Record<string, string>)["message"] ?? `HTTP ${resp.status}`,
        },
        status: resp.status,
      };
    }
    const data = ((json as Record<string, unknown>)["data"] ?? json) as T;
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
