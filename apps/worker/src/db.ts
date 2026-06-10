import {
  type ApiKeyRecord,
  type ArtifactKind,
  type ArtifactRecord,
  type BrowserSessionRecord,
  type BrowserSessionStatus,
  type CheckpointRecord,
  type EventRecord,
  type JobRecord,
  type JobStatus,
  type JobType,
  parseJsonArray,
  parseJsonObject,
  type SandboxRecord,
  type SandboxStatus,
  type JsonObject,
} from "@b0x/shared";
import type { Env } from "./env";
import { nowIso, randomId } from "./ids";

interface ApiKeyRow {
  id: string;
  name: string;
  scopes_json: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

interface SandboxRow {
  id: string;
  name: string | null;
  status: SandboxStatus;
  workspace_dir: string;
  metadata_json: string;
  created_at: string;
  updated_at: string;
  last_active_at: string | null;
  sleep_after: string | null;
  preview_hostname: string | null;
}

interface JobRow {
  id: string;
  sandbox_id: string | null;
  type: JobType;
  status: JobStatus;
  input_json: string;
  result_json: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

interface CheckpointRow {
  id: string;
  sandbox_id: string;
  name: string | null;
  dir: string;
  backup_json: string;
  manifest_key: string;
  metadata_json: string;
  created_at: string;
  restored_from: string | null;
}

interface ArtifactRow {
  id: string;
  sandbox_id: string | null;
  job_id: string | null;
  kind: ArtifactKind;
  name: string;
  r2_key: string;
  content_type: string;
  size: number | null;
  metadata_json: string;
  created_at: string;
  expires_at: string | null;
  share_token_hash: string | null;
}

interface BrowserRow {
  id: string;
  sandbox_id: string | null;
  status: BrowserSessionStatus;
  browser_session_id: string;
  current_url: string | null;
  metadata_json: string;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}

interface EventRow {
  id: string;
  sandbox_id: string | null;
  kind: string;
  message: string;
  data_json: string;
  created_at: string;
}

export function apiKeyFromRow(row: ApiKeyRow): ApiKeyRecord {
  return {
    id: row.id,
    name: row.name,
    scopes: parseJsonArray<string>(row.scopes_json),
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at ?? undefined,
    revokedAt: row.revoked_at ?? undefined,
  };
}

export function sandboxFromRow(row: SandboxRow): SandboxRecord {
  return {
    id: row.id,
    name: row.name ?? undefined,
    status: row.status,
    workspaceDir: row.workspace_dir,
    metadata: parseJsonObject(row.metadata_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastActiveAt: row.last_active_at ?? undefined,
    sleepAfter: row.sleep_after ?? undefined,
    previewHostname: row.preview_hostname ?? undefined,
  };
}

function jobFromRow(row: JobRow): JobRecord {
  return {
    id: row.id,
    sandboxId: row.sandbox_id ?? undefined,
    type: row.type,
    status: row.status,
    input: parseJsonObject(row.input_json),
    result: row.result_json ? parseJsonObject(row.result_json) : undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at ?? undefined,
  };
}

function checkpointFromRow(row: CheckpointRow): CheckpointRecord {
  return {
    id: row.id,
    sandboxId: row.sandbox_id,
    name: row.name ?? undefined,
    dir: row.dir,
    backup: parseJsonObject(row.backup_json),
    manifestKey: row.manifest_key,
    metadata: parseJsonObject(row.metadata_json),
    createdAt: row.created_at,
    restoredFrom: row.restored_from ?? undefined,
  };
}

function artifactFromRow(row: ArtifactRow): ArtifactRecord {
  return {
    id: row.id,
    sandboxId: row.sandbox_id ?? undefined,
    jobId: row.job_id ?? undefined,
    kind: row.kind,
    name: row.name,
    key: row.r2_key,
    contentType: row.content_type,
    size: row.size ?? undefined,
    metadata: parseJsonObject(row.metadata_json),
    createdAt: row.created_at,
    expiresAt: row.expires_at ?? undefined,
  };
}

function browserFromRow(row: BrowserRow): BrowserSessionRecord & { providerSessionId: string } {
  return {
    id: row.id,
    sandboxId: row.sandbox_id ?? undefined,
    status: row.status,
    currentUrl: row.current_url ?? undefined,
    metadata: parseJsonObject(row.metadata_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at ?? undefined,
    providerSessionId: row.browser_session_id,
  };
}

function eventFromRow(row: EventRow): EventRecord {
  return {
    id: row.id,
    sandboxId: row.sandbox_id ?? undefined,
    kind: row.kind,
    message: row.message,
    data: parseJsonObject(row.data_json),
    createdAt: row.created_at,
  };
}

export class Repository {
  constructor(readonly env: Env) {}

  async insertApiKey(id: string, name: string, keyHash: string, scopes: string[]): Promise<ApiKeyRecord> {
    const created = nowIso();
    await this.env.B0X_DB.prepare(
      "INSERT INTO api_keys (id, name, key_hash, scopes_json, created_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(id, name, keyHash, JSON.stringify(scopes), created).run();
    return { id, name, scopes, createdAt: created };
  }

  async getApiKeyById(id: string): Promise<(ApiKeyRecord & { keyHash: string }) | null> {
    const row = await this.env.B0X_DB.prepare(
      "SELECT id, name, key_hash, scopes_json, created_at, last_used_at, revoked_at FROM api_keys WHERE id = ?",
    ).bind(id).first<ApiKeyRow & { key_hash: string }>();
    if (!row) return null;
    return { ...apiKeyFromRow(row), keyHash: row.key_hash };
  }

  async listApiKeys(): Promise<ApiKeyRecord[]> {
    const rows = await this.env.B0X_DB.prepare(
      "SELECT id, name, scopes_json, created_at, last_used_at, revoked_at FROM api_keys ORDER BY created_at DESC",
    ).all<ApiKeyRow>();
    return (rows.results ?? []).map(apiKeyFromRow);
  }

  async touchApiKey(id: string): Promise<void> {
    await this.env.B0X_DB.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").bind(nowIso(), id).run();
  }

  async revokeApiKey(id: string): Promise<void> {
    await this.env.B0X_DB.prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ?").bind(nowIso(), id).run();
  }

  async insertSandbox(record: SandboxRecord): Promise<SandboxRecord> {
    await this.env.B0X_DB.prepare(
      `INSERT INTO sandboxes (id, name, status, workspace_dir, metadata_json, created_at, updated_at, last_active_at, sleep_after, preview_hostname)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      record.id,
      record.name ?? null,
      record.status,
      record.workspaceDir,
      JSON.stringify(record.metadata),
      record.createdAt,
      record.updatedAt,
      record.lastActiveAt ?? null,
      record.sleepAfter ?? null,
      record.previewHostname ?? null,
    ).run();
    return record;
  }

  async listSandboxes(): Promise<SandboxRecord[]> {
    const rows = await this.env.B0X_DB.prepare("SELECT * FROM sandboxes ORDER BY created_at DESC").all<SandboxRow>();
    return (rows.results ?? []).map(sandboxFromRow);
  }

  async getSandbox(id: string): Promise<SandboxRecord | null> {
    const row = await this.env.B0X_DB.prepare("SELECT * FROM sandboxes WHERE id = ?").bind(id).first<SandboxRow>();
    return row ? sandboxFromRow(row) : null;
  }

  async updateSandbox(id: string, updates: Partial<Pick<SandboxRecord, "status" | "lastActiveAt" | "metadata" | "name">>): Promise<SandboxRecord | null> {
    const current = await this.getSandbox(id);
    if (!current) return null;
    const next: SandboxRecord = {
      ...current,
      ...updates,
      updatedAt: nowIso(),
    };
    await this.env.B0X_DB.prepare(
      "UPDATE sandboxes SET name = ?, status = ?, metadata_json = ?, updated_at = ?, last_active_at = ? WHERE id = ?",
    ).bind(
      next.name ?? null,
      next.status,
      JSON.stringify(next.metadata),
      next.updatedAt,
      next.lastActiveAt ?? null,
      id,
    ).run();
    return next;
  }

  async insertSandboxToken(sandboxId: string, tokenHash: string, scopes: string[], expiresAt: string): Promise<string> {
    const id = randomId("sbtid");
    await this.env.B0X_DB.prepare(
      "INSERT INTO sandbox_tokens (id, sandbox_id, token_hash, scopes_json, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(id, sandboxId, tokenHash, JSON.stringify(scopes), expiresAt, nowIso()).run();
    return id;
  }

  async getSandboxToken(tokenHash: string): Promise<{ sandboxId: string; scopes: string[]; expiresAt: string; revokedAt?: string } | null> {
    const row = await this.env.B0X_DB.prepare(
      "SELECT sandbox_id, scopes_json, expires_at, revoked_at FROM sandbox_tokens WHERE token_hash = ?",
    ).bind(tokenHash).first<{ sandbox_id: string; scopes_json: string; expires_at: string; revoked_at: string | null }>();
    if (!row) return null;
    return {
      sandboxId: row.sandbox_id,
      scopes: parseJsonArray<string>(row.scopes_json),
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at ?? undefined,
    };
  }

  async insertJob(input: { id?: string; sandboxId?: string; type: JobType; status: JobStatus; input: JsonObject }): Promise<JobRecord> {
    const id = input.id ?? randomId("job");
    const created = nowIso();
    await this.env.B0X_DB.prepare(
      "INSERT INTO jobs (id, sandbox_id, type, status, input_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(id, input.sandboxId ?? null, input.type, input.status, JSON.stringify(input.input), created, created).run();
    return { id, sandboxId: input.sandboxId, type: input.type, status: input.status, input: input.input, createdAt: created, updatedAt: created };
  }

  async updateJob(id: string, status: JobStatus, result?: JsonObject): Promise<void> {
    const now = nowIso();
    await this.env.B0X_DB.prepare(
      "UPDATE jobs SET status = ?, result_json = ?, updated_at = ?, completed_at = ? WHERE id = ?",
    ).bind(status, result ? JSON.stringify(result) : null, now, status === "running" || status === "queued" ? null : now, id).run();
  }

  async getJob(id: string): Promise<JobRecord | null> {
    const row = await this.env.B0X_DB.prepare("SELECT * FROM jobs WHERE id = ?").bind(id).first<JobRow>();
    return row ? jobFromRow(row) : null;
  }

  async listJobs(sandboxId?: string): Promise<JobRecord[]> {
    const stmt = sandboxId
      ? this.env.B0X_DB.prepare("SELECT * FROM jobs WHERE sandbox_id = ? ORDER BY created_at DESC LIMIT 200").bind(sandboxId)
      : this.env.B0X_DB.prepare("SELECT * FROM jobs ORDER BY created_at DESC LIMIT 200");
    const rows = await stmt.all<JobRow>();
    return (rows.results ?? []).map(jobFromRow);
  }

  async insertEvent(sandboxId: string | undefined, kind: string, message: string, data: JsonObject = {}): Promise<EventRecord> {
    const id = randomId("evt");
    const created = nowIso();
    await this.env.B0X_DB.prepare(
      "INSERT INTO events (id, sandbox_id, kind, message, data_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(id, sandboxId ?? null, kind, message, JSON.stringify(data), created).run();
    return { id, sandboxId, kind, message, data, createdAt: created };
  }

  async listEvents(sandboxId?: string): Promise<EventRecord[]> {
    const stmt = sandboxId
      ? this.env.B0X_DB.prepare("SELECT * FROM events WHERE sandbox_id = ? ORDER BY created_at DESC LIMIT 200").bind(sandboxId)
      : this.env.B0X_DB.prepare("SELECT * FROM events ORDER BY created_at DESC LIMIT 200");
    const rows = await stmt.all<EventRow>();
    return (rows.results ?? []).map(eventFromRow);
  }

  async insertCheckpoint(record: CheckpointRecord): Promise<CheckpointRecord> {
    await this.env.B0X_DB.prepare(
      "INSERT INTO checkpoints (id, sandbox_id, name, dir, backup_json, manifest_key, metadata_json, created_at, restored_from) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      record.id,
      record.sandboxId,
      record.name ?? null,
      record.dir,
      JSON.stringify(record.backup),
      record.manifestKey,
      JSON.stringify(record.metadata),
      record.createdAt,
      record.restoredFrom ?? null,
    ).run();
    return record;
  }

  async listCheckpoints(sandboxId?: string): Promise<CheckpointRecord[]> {
    const stmt = sandboxId
      ? this.env.B0X_DB.prepare("SELECT * FROM checkpoints WHERE sandbox_id = ? ORDER BY created_at DESC").bind(sandboxId)
      : this.env.B0X_DB.prepare("SELECT * FROM checkpoints ORDER BY created_at DESC");
    const rows = await stmt.all<CheckpointRow>();
    return (rows.results ?? []).map(checkpointFromRow);
  }

  async getCheckpoint(id: string): Promise<CheckpointRecord | null> {
    const row = await this.env.B0X_DB.prepare("SELECT * FROM checkpoints WHERE id = ?").bind(id).first<CheckpointRow>();
    return row ? checkpointFromRow(row) : null;
  }

  async deleteCheckpoint(id: string): Promise<void> {
    await this.env.B0X_DB.prepare("DELETE FROM checkpoints WHERE id = ?").bind(id).run();
  }

  async insertArtifact(record: ArtifactRecord): Promise<ArtifactRecord> {
    await this.env.B0X_DB.prepare(
      "INSERT INTO artifacts (id, sandbox_id, job_id, kind, name, r2_key, content_type, size, metadata_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      record.id,
      record.sandboxId ?? null,
      record.jobId ?? null,
      record.kind,
      record.name,
      record.key,
      record.contentType,
      record.size ?? null,
      JSON.stringify(record.metadata),
      record.createdAt,
      record.expiresAt ?? null,
    ).run();
    return record;
  }

  async listArtifacts(sandboxId?: string): Promise<ArtifactRecord[]> {
    const stmt = sandboxId
      ? this.env.B0X_DB.prepare("SELECT * FROM artifacts WHERE sandbox_id = ? ORDER BY created_at DESC").bind(sandboxId)
      : this.env.B0X_DB.prepare("SELECT * FROM artifacts ORDER BY created_at DESC LIMIT 200");
    const rows = await stmt.all<ArtifactRow>();
    return (rows.results ?? []).map(artifactFromRow);
  }

  async listExpiredArtifacts(now = nowIso()): Promise<ArtifactRecord[]> {
    const rows = await this.env.B0X_DB.prepare(
      "SELECT * FROM artifacts WHERE expires_at IS NOT NULL AND expires_at < ? ORDER BY expires_at ASC LIMIT 500",
    ).bind(now).all<ArtifactRow>();
    return (rows.results ?? []).map(artifactFromRow);
  }

  async getArtifact(id: string): Promise<(ArtifactRecord & { shareTokenHash?: string }) | null> {
    const row = await this.env.B0X_DB.prepare("SELECT * FROM artifacts WHERE id = ?").bind(id).first<ArtifactRow>();
    return row ? { ...artifactFromRow(row), shareTokenHash: row.share_token_hash ?? undefined } : null;
  }

  async setArtifactShareHash(id: string, hash: string, expiresAt?: string): Promise<void> {
    await this.env.B0X_DB.prepare("UPDATE artifacts SET share_token_hash = ?, expires_at = ? WHERE id = ?").bind(hash, expiresAt ?? null, id).run();
  }

  async getArtifactByShareHash(hash: string): Promise<ArtifactRecord | null> {
    const row = await this.env.B0X_DB.prepare("SELECT * FROM artifacts WHERE share_token_hash = ?").bind(hash).first<ArtifactRow>();
    return row ? artifactFromRow(row) : null;
  }

  async deleteArtifact(id: string): Promise<void> {
    await this.env.B0X_DB.prepare("DELETE FROM artifacts WHERE id = ?").bind(id).run();
  }

  async insertBrowserSession(record: BrowserSessionRecord & { providerSessionId: string }): Promise<BrowserSessionRecord> {
    await this.env.B0X_DB.prepare(
      "INSERT INTO browser_sessions (id, sandbox_id, status, browser_session_id, current_url, metadata_json, created_at, updated_at, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      record.id,
      record.sandboxId ?? null,
      record.status,
      record.providerSessionId,
      record.currentUrl ?? null,
      JSON.stringify(record.metadata),
      record.createdAt,
      record.updatedAt,
      record.closedAt ?? null,
    ).run();
    return record;
  }

  async getBrowserSession(id: string): Promise<(BrowserSessionRecord & { providerSessionId: string }) | null> {
    const row = await this.env.B0X_DB.prepare("SELECT * FROM browser_sessions WHERE id = ?").bind(id).first<BrowserRow>();
    return row ? browserFromRow(row) : null;
  }

  async listBrowserSessions(sandboxId?: string): Promise<BrowserSessionRecord[]> {
    const stmt = sandboxId
      ? this.env.B0X_DB.prepare("SELECT * FROM browser_sessions WHERE sandbox_id = ? ORDER BY created_at DESC LIMIT 200").bind(sandboxId)
      : this.env.B0X_DB.prepare("SELECT * FROM browser_sessions ORDER BY created_at DESC LIMIT 200");
    const rows = await stmt.all<BrowserRow>();
    return (rows.results ?? []).map(browserFromRow);
  }

  async updateBrowserSession(id: string, updates: Partial<Pick<BrowserSessionRecord, "status" | "currentUrl" | "closedAt">>): Promise<BrowserSessionRecord | null> {
    const current = await this.getBrowserSession(id);
    if (!current) return null;
    const next = { ...current, ...updates, updatedAt: nowIso() };
    await this.env.B0X_DB.prepare(
      "UPDATE browser_sessions SET status = ?, current_url = ?, updated_at = ?, closed_at = ? WHERE id = ?",
    ).bind(next.status, next.currentUrl ?? null, next.updatedAt, next.closedAt ?? null, id).run();
    return next;
  }

  async pruneEvents(beforeIso: string): Promise<number> {
    const result = await this.env.B0X_DB.prepare("DELETE FROM events WHERE created_at < ?").bind(beforeIso).run();
    return result.meta.changes ?? 0;
  }

  async deleteDestroyedSandboxes(beforeIso: string): Promise<number> {
    const result = await this.env.B0X_DB.prepare(
      "DELETE FROM sandboxes WHERE status = 'destroyed' AND updated_at < ?",
    ).bind(beforeIso).run();
    return result.meta.changes ?? 0;
  }
}
