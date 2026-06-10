export const B0X_API_VERSION = "v1";
export const DEFAULT_WORKSPACE_DIR = "/workspace";
export const DEFAULT_SANDBOX_SLEEP_AFTER = "10m";

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export interface JsonObject {
  [key: string]: JsonValue;
}

export type SandboxStatus = "created" | "warming" | "ready" | "sleeping" | "destroyed" | "error";
export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";
export type JobType = "exec" | "code" | "browser";
export type ArtifactKind = "upload" | "download" | "stdout" | "stderr" | "checkpoint" | "screenshot" | "pdf" | "json" | "file" | "log";
export type BrowserSessionStatus = "open" | "closed" | "error";
export type CodeLanguage = "python" | "javascript" | "typescript";
export type SandboxTemplateId = "blank" | "python" | "node" | "browser-agent" | "security-tools";

export interface ApiErrorResponse {
  error: string;
  message: string;
  details?: JsonValue;
  requestId?: string;
}

export interface CreateApiKeyRequest {
  name: string;
  scopes?: string[];
}

export interface ApiKeyRecord {
  id: string;
  name: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
}

export interface CreateApiKeyResponse {
  key: string;
  record: ApiKeyRecord;
}

export interface CreateSandboxRequest {
  name?: string;
  templateId?: SandboxTemplateId;
  metadata?: JsonObject;
  sleepAfter?: string;
  wake?: boolean;
}

export interface SandboxTemplate {
  id: SandboxTemplateId;
  name: string;
  description: string;
  tags: string[];
  setupCommands: string[];
  starterFiles: Array<{
    path: string;
    content: string;
    executable?: boolean;
  }>;
  metadata: JsonObject;
}

export interface SandboxRecord {
  id: string;
  name?: string;
  status: SandboxStatus;
  workspaceDir: string;
  metadata: JsonObject;
  createdAt: string;
  updatedAt: string;
  lastActiveAt?: string;
  sleepAfter?: string;
  previewHostname?: string;
}

export interface ExecRequest {
  command: string;
  cwd?: string;
  timeoutMs?: number;
  env?: Record<string, string>;
  persistOutput?: boolean;
}

export interface ExecResult {
  jobId?: string;
  exitCode: number | null;
  success: boolean;
  stdout: string;
  stderr: string;
  stdoutArtifactId?: string;
  stderrArtifactId?: string;
}

export interface ExecStreamEvent {
  type: "start" | "stdout" | "stderr" | "complete" | "error";
  timestamp: string;
  data?: string;
  command?: string;
  exitCode?: number;
  result?: ExecResult;
  error?: string;
  sessionId?: string;
  pid?: number;
}

export interface CodeRunRequest {
  language: CodeLanguage;
  code: string;
  contextId?: string;
  timeoutMs?: number;
}

export interface CodeRunResult {
  jobId?: string;
  success: boolean;
  results: JsonValue[];
  stdout: string[];
  stderr: string[];
  contextId?: string;
}

export interface FileWriteRequest {
  path: string;
  content: string;
  encoding?: "utf-8" | "base64";
  append?: boolean;
}

export interface FileReadResponse {
  path: string;
  content: string;
  encoding: "utf-8" | "base64";
}

export interface FileEntry {
  name: string;
  path: string;
  type: "file" | "directory" | "other";
  size?: number;
  modifiedAt?: string;
}

export interface FileListResponse {
  path: string;
  files: FileEntry[];
}

export interface StartProcessRequest {
  command: string;
  cwd?: string;
  env?: Record<string, string>;
}

export interface ProcessRecord {
  id: string;
  pid?: number;
  command?: string;
  status: string;
  startedAt?: string;
  exitCode?: number | null;
}

export interface ProcessLogs {
  stdout: string;
  stderr: string;
}

export interface CreateCheckpointRequest {
  name?: string;
  dir?: string;
  ttlSeconds?: number;
  excludes?: string[];
  gitignore?: boolean;
  metadata?: JsonObject;
}

export interface CheckpointRecord {
  id: string;
  sandboxId: string;
  name?: string;
  dir: string;
  metadata: JsonObject;
  backup: JsonObject;
  manifestKey: string;
  createdAt: string;
  restoredFrom?: string;
}

export interface RestoreCheckpointRequest {
  sandboxId?: string;
  name?: string;
  metadata?: JsonObject;
  wake?: boolean;
}

export interface ArtifactRecord {
  id: string;
  sandboxId?: string;
  jobId?: string;
  kind: ArtifactKind;
  name: string;
  key: string;
  contentType: string;
  size?: number;
  metadata: JsonObject;
  createdAt: string;
  expiresAt?: string;
  shareUrl?: string;
}

export interface PutArtifactRequest {
  sandboxId?: string;
  jobId?: string;
  kind?: ArtifactKind;
  name: string;
  contentType?: string;
  contentBase64: string;
  metadata?: JsonObject;
  expiresAt?: string;
}

export interface ShareArtifactResponse {
  artifactId: string;
  shareUrl: string;
  expiresAt?: string;
}

export interface BrowserSessionRecord {
  id: string;
  sandboxId?: string;
  status: BrowserSessionStatus;
  currentUrl?: string;
  metadata: JsonObject;
  createdAt: string;
  updatedAt: string;
  closedAt?: string;
}

export interface CreateBrowserSessionRequest {
  sandboxId?: string;
  metadata?: JsonObject;
}

export interface BrowserGotoRequest {
  url: string;
  waitUntil?: "load" | "domcontentloaded" | "networkidle" | "commit";
}

export interface BrowserScreenshotRequest {
  fullPage?: boolean;
  name?: string;
}

export interface BrowserPdfRequest {
  name?: string;
  format?: string;
  printBackground?: boolean;
}

export interface BrowserExtractRequest {
  selector?: string;
  includeLinks?: boolean;
  maxTextChars?: number;
}

export interface BrowserExtractResult {
  title: string;
  url: string;
  text?: string;
  links?: Array<{ href: string; text: string }>;
}

export interface BrowserEvaluateRequest {
  expression: string;
}

export interface BrowserEvaluateResult {
  url: string;
  value: JsonValue;
}

export interface BrowserStreamRequest {
  url?: string;
  waitUntil?: BrowserGotoRequest["waitUntil"];
  format?: "jpeg" | "png";
  quality?: number;
  maxWidth?: number;
  maxHeight?: number;
  everyNthFrame?: number;
  maxFrames?: number;
  durationMs?: number;
}

export type BrowserStreamEvent =
  | {
    type: "start";
    timestamp: string;
    sessionId: string;
    url: string;
    format: "jpeg" | "png";
    maxFrames?: number;
    durationMs: number;
  }
  | {
    type: "frame";
    timestamp: string;
    sessionId: string;
    frameId: number;
    contentType: "image/jpeg" | "image/png";
    data: string;
    metadata: JsonObject;
  }
  | {
    type: "navigated";
    timestamp: string;
    sessionId: string;
    url: string;
  }
  | {
    type: "complete";
    timestamp: string;
    sessionId: string;
    url: string;
    frames: number;
  }
  | {
    type: "error";
    timestamp: string;
    sessionId: string;
    error: string;
  };

export interface BrowserInspectRequest {
  url: string;
  selector?: string;
  includeLinks?: boolean;
  screenshot?: boolean;
  pdf?: boolean;
}

export interface BrowserInspectResult {
  session: BrowserSessionRecord;
  extract: BrowserExtractResult;
  screenshotArtifact?: ArtifactRecord;
  pdfArtifact?: ArtifactRecord;
}

export interface CheckpointFileSnapshotEntry extends JsonObject {
  path: string;
  size: number;
  modifiedAt: number;
  sha256: string | null;
}

export interface CheckpointDiffResponse {
  checkpointId: string;
  sandboxId: string;
  dir: string;
  added: CheckpointFileSnapshotEntry[];
  modified: Array<{
    before: CheckpointFileSnapshotEntry;
    after: CheckpointFileSnapshotEntry;
  }>;
  deleted: CheckpointFileSnapshotEntry[];
}

export interface JobRecord {
  id: string;
  sandboxId?: string;
  type: JobType;
  status: JobStatus;
  input: JsonObject;
  result?: JsonObject;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface QueueJobRequest {
  type: JobType;
  sandboxId?: string;
  input: JsonObject;
}

export interface EventRecord {
  id: string;
  sandboxId?: string;
  kind: string;
  message: string;
  data: JsonObject;
  createdAt: string;
}

export interface MaintenanceCleanupResponse {
  expiredArtifactsDeleted: number;
  destroyedSandboxesDeleted: number;
  eventsPruned: number;
}

export const SANDBOX_TEMPLATES: SandboxTemplate[] = [
  {
    id: "blank",
    name: "Blank",
    description: "Minimal /workspace with the b0x bridge file.",
    tags: ["base"],
    setupCommands: [],
    starterFiles: [],
    metadata: { template: "blank" },
  },
  {
    id: "python",
    name: "Python",
    description: "Python workspace with uv, a script entrypoint, and a README.",
    tags: ["python", "uv", "data"],
    setupCommands: ["uv --version >/dev/null"],
    starterFiles: [
      {
        path: "/workspace/README.md",
        content: "# Python b0x\n\nRun `uv run python main.py` inside this sandbox.\n",
      },
      {
        path: "/workspace/main.py",
        content: "print('hello from b0x python')\n",
      },
    ],
    metadata: { template: "python", packageManager: "uv" },
  },
  {
    id: "node",
    name: "Node",
    description: "Node.js workspace with npm scripts and a small JS entrypoint.",
    tags: ["node", "npm", "javascript"],
    setupCommands: ["node --version >/dev/null", "npm --version >/dev/null"],
    starterFiles: [
      {
        path: "/workspace/package.json",
        content: "{\n  \"type\": \"module\",\n  \"scripts\": {\n    \"start\": \"node index.js\"\n  }\n}\n",
      },
      {
        path: "/workspace/index.js",
        content: "console.log('hello from b0x node');\n",
      },
    ],
    metadata: { template: "node", packageManager: "npm" },
  },
  {
    id: "browser-agent",
    name: "Browser Agent",
    description: "Browser automation workspace wired to the Cloudflare Browser helper.",
    tags: ["browser", "automation", "playwright"],
    setupCommands: ["b0x-browser extract https://example.com >/tmp/b0x-browser-smoke.json || true"],
    starterFiles: [
      {
        path: "/workspace/browser-task.sh",
        content: "#!/usr/bin/env bash\nset -euo pipefail\nb0x-browser screenshot \"${1:-https://example.com}\" --output /workspace/page.png\n",
        executable: true,
      },
      {
        path: "/workspace/README.md",
        content: "# Browser Agent b0x\n\nRun `./browser-task.sh https://example.com` to capture a page through Cloudflare Browser Rendering.\n",
      },
    ],
    metadata: { template: "browser-agent", browserHelper: true },
  },
  {
    id: "security-tools",
    name: "Security Tools",
    description: "Lightweight triage workspace with ripgrep, curl, and Python helpers.",
    tags: ["security", "triage", "analysis"],
    setupCommands: ["rg --version >/dev/null", "curl --version >/dev/null"],
    starterFiles: [
      {
        path: "/workspace/triage.py",
        content: "from pathlib import Path\n\nfor path in Path('.').rglob('*'):\n    if path.is_file():\n        print(path)\n",
      },
      {
        path: "/workspace/README.md",
        content: "# Security Tools b0x\n\nUse this sandbox for isolated code and artifact triage.\n",
      },
    ],
    metadata: { template: "security-tools" },
  },
];

export function getSandboxTemplate(id: string | undefined): SandboxTemplate {
  return SANDBOX_TEMPLATES.find((template) => template.id === id) ?? SANDBOX_TEMPLATES[0]!;
}

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseJsonObject(value: string | null | undefined): JsonObject {
  if (!value) return {};
  const parsed = JSON.parse(value) as unknown;
  return isJsonObject(parsed) ? parsed : {};
}

export function parseJsonArray<T = JsonValue>(value: string | null | undefined): T[] {
  if (!value) return [];
  const parsed = JSON.parse(value) as unknown;
  return Array.isArray(parsed) ? (parsed as T[]) : [];
}

export function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value;
}

export function asOptionalObject(value: unknown, field: string): JsonObject {
  if (value === undefined || value === null) return {};
  if (!isJsonObject(value)) {
    throw new Error(`${field} must be an object`);
  }
  return value;
}

export function safeName(value: string): string {
  const cleaned = value.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned.slice(0, 120) || "item";
}

export function joinApiPath(...parts: string[]): string {
  const path = parts
    .map((part) => part.replace(/^\/+|\/+$/g, ""))
    .filter(Boolean)
    .join("/");
  return `/${path}`;
}
