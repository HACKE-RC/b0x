import {
  type ApiKeyRecord,
  type ArtifactRecord,
  type BrowserExtractRequest,
  type BrowserExtractResult,
  type BrowserEvaluateRequest,
  type BrowserEvaluateResult,
  type BrowserGotoRequest,
  type BrowserInspectRequest,
  type BrowserInspectResult,
  type BrowserPdfRequest,
  type BrowserScreenshotRequest,
  type BrowserSessionRecord,
  type BrowserStreamEvent,
  type BrowserStreamRequest,
  type CheckpointDiffResponse,
  type CheckpointRecord,
  type CodeRunRequest,
  type CodeRunResult,
  type CreateApiKeyRequest,
  type CreateApiKeyResponse,
  type CreateBrowserSessionRequest,
  type CreateCheckpointRequest,
  type CreateSandboxRequest,
  type ExecRequest,
  type ExecResult,
  type FileListResponse,
  type FileReadResponse,
  type FileWriteRequest,
  type EventRecord,
  type JobRecord,
  joinApiPath,
  type MaintenanceCleanupResponse,
  type ProcessLogs,
  type ProcessRecord,
  type PutArtifactRequest,
  type QueueJobRequest,
  type RestoreCheckpointRequest,
  type SandboxRecord,
  type SandboxTemplate,
  type ShareArtifactResponse,
  type StartProcessRequest,
} from "@b0x/shared";

export type FetchLike = typeof fetch;

export interface B0xClientOptions {
  baseUrl: string;
  apiKey?: string;
  adminToken?: string;
  fetchImpl?: FetchLike;
  defaultHeaders?: Record<string, string>;
}

interface RequestOptions {
  admin?: boolean;
  signal?: AbortSignal;
}

export class B0xError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly responseBody: unknown,
  ) {
    super(message);
    this.name = "B0xError";
  }
}

async function readResponseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length === 0) return undefined;
  const trimmed = text.trimStart();
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json") || trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return text;
}

export class B0xClient {
  readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly adminToken: string | undefined;
  private readonly fetchImpl: FetchLike;
  private readonly defaultHeaders: Record<string, string>;

  constructor(options: B0xClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/g, "");
    this.apiKey = options.apiKey;
    this.adminToken = options.adminToken;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis) as FetchLike;
    this.defaultHeaders = options.defaultHeaders ?? {};
  }

  withApiKey(apiKey: string): B0xClient {
    const options: B0xClientOptions = {
      baseUrl: this.baseUrl,
      apiKey,
      fetchImpl: this.fetchImpl,
      defaultHeaders: this.defaultHeaders,
    };
    if (this.adminToken) options.adminToken = this.adminToken;
    return new B0xClient(options);
  }

  async health(): Promise<{ ok: true; service: string; version: string }> {
    return this.request("GET", "/health");
  }

  async listTemplates(): Promise<SandboxTemplate[]> {
    return this.request("GET", "/api/templates");
  }

  async createApiKey(input: CreateApiKeyRequest): Promise<CreateApiKeyResponse> {
    return this.request("POST", "/api/auth/keys", input, { admin: true });
  }

  async listApiKeys(): Promise<ApiKeyRecord[]> {
    return this.request("GET", "/api/auth/keys");
  }

  async revokeApiKey(keyId: string): Promise<{ status: "revoked" }> {
    return this.request("DELETE", joinApiPath("/api/auth/keys", keyId));
  }

  async createSandbox(input: CreateSandboxRequest = {}): Promise<SandboxRecord> {
    return this.request("POST", "/api/sandboxes", input);
  }

  async listSandboxes(): Promise<SandboxRecord[]> {
    return this.request("GET", "/api/sandboxes");
  }

  async getSandbox(id: string): Promise<SandboxRecord> {
    return this.request("GET", joinApiPath("/api/sandboxes", id));
  }

  async wakeSandbox(id: string): Promise<SandboxRecord> {
    return this.request("POST", joinApiPath("/api/sandboxes", id, "wake"));
  }

  async destroySandbox(id: string): Promise<{ status: "destroyed" }> {
    return this.request("DELETE", joinApiPath("/api/sandboxes", id));
  }

  async exec(id: string, input: ExecRequest): Promise<ExecResult> {
    return this.request("POST", joinApiPath("/api/sandboxes", id, "exec"), input);
  }

  async execStream(id: string, input: ExecRequest): Promise<Response> {
    return this.raw("POST", joinApiPath("/api/sandboxes", id, "exec", "stream"), input);
  }

  async runCode(id: string, input: CodeRunRequest): Promise<CodeRunResult> {
    return this.request("POST", joinApiPath("/api/sandboxes", id, "code"), input);
  }

  async readFile(id: string, path: string, encoding: "utf-8" | "base64" = "utf-8"): Promise<FileReadResponse> {
    const query = new URLSearchParams({ path, encoding });
    return this.request("GET", `${joinApiPath("/api/sandboxes", id, "files/read")}?${query}`);
  }

  async writeFile(id: string, input: FileWriteRequest): Promise<{ status: string; path: string }> {
    return this.request("PUT", joinApiPath("/api/sandboxes", id, "files/write"), input);
  }

  async listFiles(id: string, path = "/workspace"): Promise<FileListResponse> {
    const query = new URLSearchParams({ path });
    return this.request("GET", `${joinApiPath("/api/sandboxes", id, "files")}?${query}`);
  }

  async startProcess(id: string, input: StartProcessRequest): Promise<ProcessRecord> {
    return this.request("POST", joinApiPath("/api/sandboxes", id, "processes"), input);
  }

  async listProcesses(id: string): Promise<ProcessRecord[]> {
    return this.request("GET", joinApiPath("/api/sandboxes", id, "processes"));
  }

  async processLogs(id: string, processId: string): Promise<ProcessLogs> {
    return this.request("GET", joinApiPath("/api/sandboxes", id, "processes", processId, "logs"));
  }

  async killProcess(id: string, processId: string, signal = "SIGTERM"): Promise<{ status: string }> {
    return this.request("POST", joinApiPath("/api/sandboxes", id, "processes", processId, "kill"), { signal });
  }

  async createCheckpoint(id: string, input: CreateCheckpointRequest = {}): Promise<CheckpointRecord> {
    return this.request("POST", joinApiPath("/api/sandboxes", id, "checkpoints"), input);
  }

  async listCheckpoints(sandboxId?: string): Promise<CheckpointRecord[]> {
    const query = sandboxId ? `?${new URLSearchParams({ sandboxId })}` : "";
    return this.request("GET", `/api/checkpoints${query}`);
  }

  async diffCheckpoint(id: string, sandboxId?: string): Promise<CheckpointDiffResponse> {
    const query = sandboxId ? `?${new URLSearchParams({ sandboxId })}` : "";
    return this.request("GET", `${joinApiPath("/api/checkpoints", id, "diff")}${query}`);
  }

  async restoreCheckpoint(id: string, input: RestoreCheckpointRequest = {}): Promise<SandboxRecord> {
    return this.request("POST", joinApiPath("/api/checkpoints", id, "restore"), input);
  }

  async deleteCheckpoint(id: string): Promise<{ status: "deleted" }> {
    return this.request("DELETE", joinApiPath("/api/checkpoints", id));
  }

  async putArtifact(input: PutArtifactRequest): Promise<ArtifactRecord> {
    return this.request("POST", "/api/artifacts", input);
  }

  async listArtifacts(sandboxId?: string): Promise<ArtifactRecord[]> {
    const query = sandboxId ? `?${new URLSearchParams({ sandboxId })}` : "";
    return this.request("GET", `/api/artifacts${query}`);
  }

  async getArtifact(id: string): Promise<ArtifactRecord> {
    return this.request("GET", joinApiPath("/api/artifacts", id));
  }

  async shareArtifact(id: string, expiresAt?: string): Promise<ShareArtifactResponse> {
    return this.request("POST", joinApiPath("/api/artifacts", id, "share"), { expiresAt });
  }

  async deleteArtifact(id: string): Promise<{ status: "deleted" }> {
    return this.request("DELETE", joinApiPath("/api/artifacts", id));
  }

  async downloadArtifact(id: string): Promise<ArrayBuffer> {
    const response = await this.raw("GET", joinApiPath("/api/artifacts", id, "download"));
    return response.arrayBuffer();
  }

  async createBrowserSession(input: CreateBrowserSessionRequest = {}): Promise<BrowserSessionRecord> {
    return this.request("POST", "/api/browser/sessions", input);
  }

  async listBrowserSessions(sandboxId?: string): Promise<BrowserSessionRecord[]> {
    const query = sandboxId ? `?${new URLSearchParams({ sandboxId })}` : "";
    return this.request("GET", `/api/browser/sessions${query}`);
  }

  async goto(sessionId: string, input: BrowserGotoRequest): Promise<BrowserSessionRecord> {
    return this.request("POST", joinApiPath("/api/browser/sessions", sessionId, "goto"), input);
  }

  async screenshot(sessionId: string, input: BrowserScreenshotRequest = {}): Promise<ArtifactRecord> {
    return this.request("POST", joinApiPath("/api/browser/sessions", sessionId, "screenshot"), input);
  }

  async pdf(sessionId: string, input: BrowserPdfRequest = {}): Promise<ArtifactRecord> {
    return this.request("POST", joinApiPath("/api/browser/sessions", sessionId, "pdf"), input);
  }

  async extract(sessionId: string, input: BrowserExtractRequest = {}): Promise<BrowserExtractResult> {
    return this.request("POST", joinApiPath("/api/browser/sessions", sessionId, "extract"), input);
  }

  async evaluate(sessionId: string, input: BrowserEvaluateRequest): Promise<BrowserEvaluateResult> {
    return this.request("POST", joinApiPath("/api/browser/sessions", sessionId, "evaluate"), input);
  }

  async streamBrowser(sessionId: string, input: BrowserStreamRequest = {}, options: { signal?: AbortSignal } = {}): Promise<Response> {
    return this.raw("POST", joinApiPath("/api/browser/sessions", sessionId, "stream"), input, { signal: options.signal });
  }

  async closeBrowserSession(sessionId: string): Promise<BrowserSessionRecord> {
    return this.request("POST", joinApiPath("/api/browser/sessions", sessionId, "close"));
  }

  async inspectBrowser(input: BrowserInspectRequest): Promise<BrowserInspectResult> {
    return this.request("POST", "/api/browser/inspect", input);
  }

  async queueJob(input: QueueJobRequest): Promise<JobRecord> {
    return this.request("POST", "/api/jobs", input);
  }

  async getJob(id: string): Promise<JobRecord> {
    return this.request("GET", joinApiPath("/api/jobs", id));
  }

  async listJobs(sandboxId?: string): Promise<JobRecord[]> {
    const query = sandboxId ? `?${new URLSearchParams({ sandboxId })}` : "";
    return this.request("GET", `/api/jobs${query}`);
  }

  async listEvents(sandboxId?: string): Promise<EventRecord[]> {
    const query = sandboxId ? `?${new URLSearchParams({ sandboxId })}` : "";
    return this.request("GET", `/api/events${query}`);
  }

  async cleanup(): Promise<MaintenanceCleanupResponse> {
    return this.request("POST", "/api/maintenance/cleanup", undefined, { admin: true });
  }

  terminalUrl(id: string, cols = 100, rows = 30): string {
    const url = new URL(joinApiPath("/api/sandboxes", id, "terminal"), this.baseUrl);
    url.searchParams.set("cols", String(cols));
    url.searchParams.set("rows", String(rows));
    return url.toString().replace(/^http/, "ws");
  }

  private async request<T>(method: string, path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    const response = await this.raw(method, path, body, options);
    if (response.status === 204) return undefined as T;
    const parsed = await readResponseBody(response);
    if (typeof parsed === "string") {
      const contentType = response.headers.get("content-type") ?? "unknown";
      throw new B0xError(
        `Expected JSON from b0x API but got ${contentType}. Check the API URL; it may be serving an HTML app instead of the Worker API.`,
        response.status,
        parsed.slice(0, 500),
      );
    }
    return parsed as T;
  }

  private async raw(method: string, path: string, body?: unknown, options: RequestOptions = {}): Promise<Response> {
    const headers: Record<string, string> = { ...this.defaultHeaders };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    if (options.admin && this.adminToken) headers["x-b0x-admin-token"] = this.adminToken;
    let payload: BodyInit | undefined;
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const init: RequestInit = {
      method,
      headers,
    };
    if (payload !== undefined) init.body = payload;
    if (options.signal) init.signal = options.signal;
    const response = await this.fetchImpl(new URL(path, this.baseUrl), init);
    if (!response.ok) {
      const parsed = await readResponseBody(response);
      const message = typeof parsed === "object" && parsed !== null && "message" in parsed
        ? String((parsed as { message?: unknown }).message)
        : `b0x request failed with HTTP ${response.status}`;
      throw new B0xError(message, response.status, parsed);
    }
    return response;
  }
}

export type {
  ArtifactRecord,
  BrowserExtractResult,
  BrowserEvaluateResult,
  BrowserInspectResult,
  BrowserSessionRecord,
  BrowserStreamEvent,
  BrowserStreamRequest,
  CheckpointDiffResponse,
  CheckpointRecord,
  EventRecord,
  ExecResult,
  FileListResponse,
  FileReadResponse,
  JobRecord,
  MaintenanceCleanupResponse,
  ProcessLogs,
  ProcessRecord,
  SandboxRecord,
  SandboxTemplate,
};
