CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE TABLE IF NOT EXISTS sandboxes (
  id TEXT PRIMARY KEY,
  name TEXT,
  status TEXT NOT NULL,
  workspace_dir TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_active_at TEXT,
  sleep_after TEXT,
  preview_hostname TEXT
);

CREATE TABLE IF NOT EXISTS sandbox_tokens (
  id TEXT PRIMARY KEY,
  sandbox_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL DEFAULT '[]',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  FOREIGN KEY (sandbox_id) REFERENCES sandboxes(id)
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  sandbox_id TEXT,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  input_json TEXT NOT NULL,
  result_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  sandbox_id TEXT,
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  data_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS checkpoints (
  id TEXT PRIMARY KEY,
  sandbox_id TEXT NOT NULL,
  name TEXT,
  dir TEXT NOT NULL,
  backup_json TEXT NOT NULL,
  manifest_key TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  restored_from TEXT,
  FOREIGN KEY (sandbox_id) REFERENCES sandboxes(id)
);

CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  sandbox_id TEXT,
  job_id TEXT,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  expires_at TEXT,
  share_token_hash TEXT UNIQUE
);

CREATE TABLE IF NOT EXISTS browser_sessions (
  id TEXT PRIMARY KEY,
  sandbox_id TEXT,
  status TEXT NOT NULL,
  browser_session_id TEXT NOT NULL,
  current_url TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_sandboxes_created ON sandboxes(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_sandbox ON jobs(sandbox_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_sandbox ON events(sandbox_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_checkpoints_sandbox ON checkpoints(sandbox_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_artifacts_sandbox ON artifacts(sandbox_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_browser_sessions_sandbox ON browser_sessions(sandbox_id, created_at DESC);

