import { Hono } from "hono";
import {
  DEFAULT_WORKSPACE_DIR,
  type BrowserExtractRequest,
  type BrowserEvaluateRequest,
  type BrowserGotoRequest,
  type BrowserInspectRequest,
  type BrowserPdfRequest,
  type BrowserScreenshotRequest,
  type BrowserStreamRequest,
  type CheckpointDiffResponse,
  type CheckpointFileSnapshotEntry,
  type CodeRunRequest,
  type CreateBrowserSessionRequest,
  type CreateCheckpointRequest,
  type CreateSandboxRequest,
  type ExecRequest,
  type FileWriteRequest,
  type PutArtifactRequest,
  type QueueJobRequest,
  type RestoreCheckpointRequest,
  SANDBOX_TEMPLATES,
  type StartProcessRequest,
  asNonEmptyString,
  asOptionalObject,
  isJsonObject,
} from "@b0x/shared";
import type { Env } from "./env";
import { requireAdmin, requireApiKey, requireApiKeyOrAdmin, assertSandboxScope, requireScope } from "./auth";
import { downloadArtifact, downloadSharedArtifact, putArtifact, shareArtifact } from "./artifacts";
import {
  closeBrowserSession,
  createBrowserSession,
  evaluateBrowser,
  extractBrowser,
  gotoBrowser,
  inspectBrowser,
  oneShotBrowserRun,
  pdfBrowser,
  screenshotBrowser,
  streamBrowser,
} from "./browser";
import { Repository } from "./db";
import { HttpError, jsonError, ok, readJson } from "./http";
import { enqueueJob } from "./jobs";
import { nowIso, randomId } from "./ids";
import { createApiKey } from "./auth";
import { createSandboxRecord, getSandboxOrThrow, provisionSandbox, runExec, runExecStream, sandboxBinding, snapshotDirectory } from "./sandboxes";

function maxActiveSandboxes(env: Env): number {
  return Number(env.MAX_ACTIVE_SANDBOXES ?? "25");
}

async function enforceSandboxQuota(env: Env): Promise<void> {
  const active = (await new Repository(env).listSandboxes()).filter((sandbox) => sandbox.status !== "destroyed").length;
  const max = maxActiveSandboxes(env);
  if (active >= max) {
    throw new HttpError(429, `Active sandbox quota reached (${max})`);
  }
}

function snapshotFromMetadata(value: unknown): CheckpointFileSnapshotEntry[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is CheckpointFileSnapshotEntry => {
    return isJsonObject(item) && typeof item.path === "string" && typeof item.size === "number" && typeof item.modifiedAt === "number";
  });
}

function diffSnapshots(input: {
  checkpointId: string;
  sandboxId: string;
  dir: string;
  before: CheckpointFileSnapshotEntry[];
  after: CheckpointFileSnapshotEntry[];
}): CheckpointDiffResponse {
  const beforeByPath = new Map(input.before.map((entry) => [entry.path, entry]));
  const afterByPath = new Map(input.after.map((entry) => [entry.path, entry]));
  const added: CheckpointFileSnapshotEntry[] = [];
  const modified: CheckpointDiffResponse["modified"] = [];
  const deleted: CheckpointFileSnapshotEntry[] = [];

  for (const after of input.after) {
    const before = beforeByPath.get(after.path);
    if (!before) {
      added.push(after);
    } else if (before.size !== after.size || before.sha256 !== after.sha256) {
      modified.push({ before, after });
    }
  }
  for (const before of input.before) {
    if (!afterByPath.has(before.path)) deleted.push(before);
  }
  return {
    checkpointId: input.checkpointId,
    sandboxId: input.sandboxId,
    dir: input.dir,
    added,
    modified,
    deleted,
  };
}

export function createApp(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();

  app.onError((error, c) => jsonError(error, c.req.header("cf-ray") ?? undefined));

  app.get("/health", (c) => c.json({ ok: true, service: "b0x", version: "0.1.0" }));

  app.get("/api/templates", async (c) => {
    await requireApiKey(c);
    return ok(SANDBOX_TEMPLATES);
  });

  app.post("/api/auth/keys", async (c) => {
    await requireAdmin(c);
    const input = await readJson<{ name: string; scopes?: string[] }>(c.req.raw);
    return ok(await createApiKey(c.env, { name: asNonEmptyString(input.name, "name"), scopes: input.scopes }));
  });

  app.get("/api/auth/keys", async (c) => {
    await requireApiKey(c);
    return ok(await new Repository(c.env).listApiKeys());
  });

  app.delete("/api/auth/keys/:id", async (c) => {
    await requireApiKeyOrAdmin(c);
    await new Repository(c.env).revokeApiKey(c.req.param("id"));
    return ok({ status: "revoked" as const });
  });

  app.get("/api/sandboxes", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "sandboxes:read");
    return ok(await new Repository(c.env).listSandboxes());
  });

  app.post("/api/sandboxes", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "sandboxes:write");
    await enforceSandboxQuota(c.env);
    const input = await readJson<CreateSandboxRequest>(c.req.raw);
    return ok(await createSandboxRecord(c.env, input, c.req.url), 201);
  });

  app.get("/api/sandboxes/:id", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "sandboxes:read");
    return ok(await getSandboxOrThrow(c.env, c.req.param("id")));
  });

  app.post("/api/sandboxes/:id/wake", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "sandboxes:write");
    const record = await getSandboxOrThrow(c.env, c.req.param("id"));
    await provisionSandbox(c.env, record, c.req.url);
    const updated = await new Repository(c.env).updateSandbox(record.id, { status: "ready", lastActiveAt: nowIso() });
    return ok(updated ?? record);
  });

  app.delete("/api/sandboxes/:id", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "sandboxes:write");
    const record = await getSandboxOrThrow(c.env, c.req.param("id"));
    await sandboxBinding(c.env, record.id, record.sleepAfter).destroy();
    await new Repository(c.env).updateSandbox(record.id, { status: "destroyed", lastActiveAt: nowIso() });
    return ok({ status: "destroyed" as const });
  });

  app.post("/api/sandboxes/:id/exec", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "sandboxes:exec");
    const record = await getSandboxOrThrow(c.env, c.req.param("id"));
    const input = await readJson<ExecRequest>(c.req.raw);
    return ok(await runExec(c.env, record, input, c.req.url));
  });

  app.post("/api/sandboxes/:id/exec/stream", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "sandboxes:exec");
    const record = await getSandboxOrThrow(c.env, c.req.param("id"));
    const input = await readJson<ExecRequest>(c.req.raw);
    return runExecStream(c.env, record, input, c.req.url);
  });

  app.post("/api/sandboxes/:id/code", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "sandboxes:exec");
    const record = await getSandboxOrThrow(c.env, c.req.param("id"));
    await provisionSandbox(c.env, record, c.req.url);
    const input = await readJson<CodeRunRequest>(c.req.raw);
    const sandbox = sandboxBinding(c.env, record.id, record.sleepAfter);
    const context = input.contextId ? { id: input.contextId } : await sandbox.createCodeContext({ language: input.language });
    const result = await sandbox.runCode(input.code, { context, timeout: input.timeoutMs });
    return ok({
      success: true,
      results: Array.isArray(result.results) ? result.results : [],
      stdout: (result.logs as { stdout?: string[] } | undefined)?.stdout ?? [],
      stderr: (result.logs as { stderr?: string[] } | undefined)?.stderr ?? [],
      contextId: context.id,
    });
  });

  app.get("/api/sandboxes/:id/terminal", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "sandboxes:terminal");
    const record = await getSandboxOrThrow(c.env, c.req.param("id"));
    const cols = Number(c.req.query("cols") ?? "100");
    const rows = Number(c.req.query("rows") ?? "30");
    await provisionSandbox(c.env, record, c.req.url);
    return sandboxBinding(c.env, record.id, record.sleepAfter).terminal(c.req.raw, { cols, rows, cwd: record.workspaceDir });
  });

  app.get("/api/sandboxes/:id/files", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "files:read");
    const record = await getSandboxOrThrow(c.env, c.req.param("id"));
    const path = c.req.query("path") ?? DEFAULT_WORKSPACE_DIR;
    const files = await sandboxBinding(c.env, record.id, record.sleepAfter).listFiles(path);
    return ok({ path, files });
  });

  app.get("/api/sandboxes/:id/files/read", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "files:read");
    const record = await getSandboxOrThrow(c.env, c.req.param("id"));
    const path = asNonEmptyString(c.req.query("path"), "path");
    const encoding = c.req.query("encoding") === "base64" ? "base64" : "utf-8";
    const content = await sandboxBinding(c.env, record.id, record.sleepAfter).readFile(path);
    const value = typeof content === "string" ? content : content.content ?? "";
    const encoded = encoding === "base64"
      ? btoa(String.fromCharCode(...new TextEncoder().encode(value)))
      : value;
    return ok({ path, content: encoded, encoding });
  });

  app.put("/api/sandboxes/:id/files/write", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "files:write");
    const record = await getSandboxOrThrow(c.env, c.req.param("id"));
    const input = await readJson<FileWriteRequest>(c.req.raw);
    const content = input.encoding === "base64"
      ? Uint8Array.from(atob(input.content), (char) => char.charCodeAt(0))
      : input.content;
    await sandboxBinding(c.env, record.id, record.sleepAfter).writeFile(input.path, content, { append: input.append ?? false });
    return ok({ status: input.append ? "appended" : "written", path: input.path });
  });

  app.post("/api/sandboxes/:id/processes", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "processes:write");
    const record = await getSandboxOrThrow(c.env, c.req.param("id"));
    const input = await readJson<StartProcessRequest>(c.req.raw);
    const process = await sandboxBinding(c.env, record.id, record.sleepAfter).startProcess(input.command, {
      cwd: input.cwd ?? record.workspaceDir,
      env: input.env,
    });
    return ok(process);
  });

  app.get("/api/sandboxes/:id/processes", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "processes:read");
    const record = await getSandboxOrThrow(c.env, c.req.param("id"));
    return ok(await sandboxBinding(c.env, record.id, record.sleepAfter).listProcesses());
  });

  app.get("/api/sandboxes/:id/processes/:processId/logs", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "processes:read");
    const record = await getSandboxOrThrow(c.env, c.req.param("id"));
    const processes = await sandboxBinding(c.env, record.id, record.sleepAfter).listProcesses();
    const process = processes.find((item) => String(item.id) === c.req.param("processId"));
    if (!process || typeof process.getLogs !== "function") throw new HttpError(404, "Process not found or logs unavailable");
    return ok(await (process.getLogs as () => Promise<unknown>)());
  });

  app.post("/api/sandboxes/:id/processes/:processId/kill", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "processes:write");
    const record = await getSandboxOrThrow(c.env, c.req.param("id"));
    const body = await readJson<{ signal?: string }>(c.req.raw);
    const processes = await sandboxBinding(c.env, record.id, record.sleepAfter).listProcesses();
    const process = processes.find((item) => String(item.id) === c.req.param("processId"));
    if (!process || typeof process.kill !== "function") throw new HttpError(404, "Process not found or kill unavailable");
    await (process.kill as (signal?: string) => Promise<unknown>)(body.signal ?? "SIGTERM");
    return ok({ status: "killed" });
  });

  app.post("/api/sandboxes/:id/checkpoints", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "checkpoints:write");
    const record = await getSandboxOrThrow(c.env, c.req.param("id"));
    const input = await readJson<CreateCheckpointRequest>(c.req.raw);
    const sandbox = sandboxBinding(c.env, record.id, record.sleepAfter);
    const dir = input.dir ?? record.workspaceDir;
    const fileSnapshot = await snapshotDirectory(c.env, record, dir);
    const backup = await sandbox.createBackup({
      dir,
      name: input.name ?? `${record.id}-${Date.now()}`,
      ttl: input.ttlSeconds ?? Number(c.env.CHECKPOINT_TTL_SECONDS ?? "604800"),
      excludes: input.excludes ?? ["node_modules", ".git"],
      gitignore: input.gitignore ?? true,
      localBucket: true,
      compression: { format: "lz4", threads: 2 },
    });
    const id = randomId("chk");
    const manifestKey = `sandboxes/${record.id}/checkpoints/${id}/manifest.json`;
    const checkpoint = {
      id,
      sandboxId: record.id,
      name: input.name,
      dir,
      backup: backup as never,
      manifestKey,
      metadata: { ...(input.metadata ?? {}), fileSnapshot },
      createdAt: nowIso(),
    };
    await c.env.B0X_ARTIFACTS.put(manifestKey, JSON.stringify(checkpoint, null, 2), {
      httpMetadata: { contentType: "application/json" },
    });
    return ok(await new Repository(c.env).insertCheckpoint(checkpoint), 201);
  });

  app.get("/api/checkpoints", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "checkpoints:read");
    return ok(await new Repository(c.env).listCheckpoints(c.req.query("sandboxId")));
  });

  app.get("/api/checkpoints/:id/diff", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "checkpoints:read");
    const repo = new Repository(c.env);
    const checkpoint = await repo.getCheckpoint(c.req.param("id"));
    if (!checkpoint) throw new HttpError(404, "Checkpoint not found");
    const sandbox = await getSandboxOrThrow(c.env, c.req.query("sandboxId") ?? checkpoint.sandboxId);
    const before = snapshotFromMetadata(checkpoint.metadata.fileSnapshot);
    if (before.length === 0) {
      throw new HttpError(409, "Checkpoint does not include a file snapshot");
    }
    const after = await snapshotDirectory(c.env, sandbox, checkpoint.dir);
    return ok(diffSnapshots({
      checkpointId: checkpoint.id,
      sandboxId: sandbox.id,
      dir: checkpoint.dir,
      before,
      after,
    }));
  });

  app.post("/api/checkpoints/:id/restore", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "checkpoints:write");
    const repo = new Repository(c.env);
    const checkpoint = await repo.getCheckpoint(c.req.param("id"));
    if (!checkpoint) throw new HttpError(404, "Checkpoint not found");
    const input = await readJson<RestoreCheckpointRequest>(c.req.raw);
    const sandbox = input.sandboxId
      ? await getSandboxOrThrow(c.env, input.sandboxId)
      : await createSandboxRecord(c.env, {
        name: input.name ?? `${checkpoint.name ?? checkpoint.id}-restore`,
        metadata: { ...(input.metadata ?? {}), restoredFrom: checkpoint.id },
        wake: false,
      }, c.req.url);
    await sandboxBinding(c.env, sandbox.id, sandbox.sleepAfter).restoreBackup(checkpoint.backup);
    await repo.updateSandbox(sandbox.id, { status: "ready", lastActiveAt: nowIso() });
    return ok(await getSandboxOrThrow(c.env, sandbox.id));
  });

  app.delete("/api/checkpoints/:id", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "checkpoints:write");
    await new Repository(c.env).deleteCheckpoint(c.req.param("id"));
    return ok({ status: "deleted" as const });
  });

  app.post("/api/artifacts", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "artifacts:write");
    const input = await readJson<PutArtifactRequest>(c.req.raw);
    const bytes = Uint8Array.from(atob(input.contentBase64), (char) => char.charCodeAt(0));
    return ok(await putArtifact(c.env, {
      sandboxId: input.sandboxId,
      jobId: input.jobId,
      kind: input.kind ?? "upload",
      name: input.name,
      contentType: input.contentType,
      bytes,
      metadata: input.metadata,
      expiresAt: input.expiresAt,
    }), 201);
  });

  app.get("/api/artifacts", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "artifacts:read");
    return ok(await new Repository(c.env).listArtifacts(c.req.query("sandboxId")));
  });

  app.get("/api/artifacts/:id", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "artifacts:read");
    const artifact = await new Repository(c.env).getArtifact(c.req.param("id"));
    if (!artifact) throw new HttpError(404, "Artifact not found");
    return ok(artifact);
  });

  app.get("/api/artifacts/:id/download", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "artifacts:read");
    return downloadArtifact(c.env, c.req.param("id"));
  });

  app.post("/api/artifacts/:id/share", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "artifacts:write");
    const input = await readJson<{ expiresAt?: string }>(c.req.raw);
    return ok(await shareArtifact(c.env, c.req.param("id"), new URL(c.req.url).origin, input.expiresAt));
  });

  app.delete("/api/artifacts/:id", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "artifacts:write");
    const artifact = await new Repository(c.env).getArtifact(c.req.param("id"));
    if (artifact) await c.env.B0X_ARTIFACTS.delete(artifact.key);
    await new Repository(c.env).deleteArtifact(c.req.param("id"));
    return ok({ status: "deleted" as const });
  });

  app.get("/share/:token", async (c) => downloadSharedArtifact(c.env, c.req.param("token")));

  app.post("/api/browser/sessions", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "browser:write");
    return ok(await createBrowserSession(c.env, await readJson<CreateBrowserSessionRequest>(c.req.raw)), 201);
  });

  app.get("/api/browser/sessions", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "browser:read");
    return ok(await new Repository(c.env).listBrowserSessions(c.req.query("sandboxId")));
  });

  app.post("/api/browser/sessions/:id/goto", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "browser:write");
    return ok(await gotoBrowser(c.env, c.req.param("id"), await readJson<BrowserGotoRequest>(c.req.raw)));
  });

  app.post("/api/browser/sessions/:id/screenshot", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "browser:write");
    return ok(await screenshotBrowser(c.env, c.req.param("id"), await readJson<BrowserScreenshotRequest>(c.req.raw)));
  });

  app.post("/api/browser/sessions/:id/pdf", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "browser:write");
    return ok(await pdfBrowser(c.env, c.req.param("id"), await readJson<BrowserPdfRequest>(c.req.raw)));
  });

  app.post("/api/browser/sessions/:id/extract", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "browser:read");
    return ok(await extractBrowser(c.env, c.req.param("id"), await readJson<BrowserExtractRequest>(c.req.raw)));
  });

  app.post("/api/browser/sessions/:id/evaluate", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "browser:write");
    return ok(await evaluateBrowser(c.env, c.req.param("id"), await readJson<BrowserEvaluateRequest>(c.req.raw)));
  });

  app.post("/api/browser/sessions/:id/stream", async (c) => {
    const principal = await requireApiKey(c);
    const input = await readJson<BrowserStreamRequest>(c.req.raw);
    requireScope(principal, input.url ? "browser:write" : "browser:read");
    return streamBrowser(c.env, c.req.param("id"), input, c.req.raw.signal, c.executionCtx);
  });

  app.post("/api/browser/sessions/:id/close", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "browser:write");
    return ok(await closeBrowserSession(c.env, c.req.param("id")));
  });

  app.post("/api/browser/inspect", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "browser:write");
    return ok(await inspectBrowser(c.env, await readJson<BrowserInspectRequest>(c.req.raw)), 201);
  });

  app.post("/api/sandboxes/:id/browser/run", async (c) => {
    const principal = await requireApiKey(c);
    const sandboxId = c.req.param("id");
    assertSandboxScope(principal, sandboxId);
    const body = await readJson<{ action: string; url?: string }>(c.req.raw);
    return oneShotBrowserRun(c.env, { action: body.action, url: body.url, sandboxId });
  });

  app.post("/api/jobs", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "jobs:write");
    const input = await readJson<QueueJobRequest>(c.req.raw);
    const id = await enqueueJob(c.env, {
      type: input.type,
      sandboxId: input.sandboxId,
      input: asOptionalObject(input.input, "input"),
      requestUrl: c.req.url,
    });
    const job = await new Repository(c.env).getJob(id);
    return ok(job, 202);
  });

  app.get("/api/jobs/:id", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "jobs:read");
    const job = await new Repository(c.env).getJob(c.req.param("id"));
    if (!job) throw new HttpError(404, "Job not found");
    return ok(job);
  });

  app.get("/api/jobs", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "jobs:read");
    return ok(await new Repository(c.env).listJobs(c.req.query("sandboxId")));
  });

  app.get("/api/events", async (c) => {
    const principal = await requireApiKey(c);
    requireScope(principal, "events:read");
    return ok(await new Repository(c.env).listEvents(c.req.query("sandboxId")));
  });

  app.post("/api/maintenance/cleanup", async (c) => {
    await requireAdmin(c);
    const repo = new Repository(c.env);
    const expired = await repo.listExpiredArtifacts();
    let expiredArtifactsDeleted = 0;
    for (const artifact of expired) {
      await c.env.B0X_ARTIFACTS.delete(artifact.key);
      await repo.deleteArtifact(artifact.id);
      expiredArtifactsDeleted += 1;
    }
    const retentionDays = Number(c.env.EVENT_RETENTION_DAYS ?? "30");
    const before = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
    return ok({
      expiredArtifactsDeleted,
      destroyedSandboxesDeleted: await repo.deleteDestroyedSandboxes(before),
      eventsPruned: await repo.pruneEvents(before),
    });
  });

  return app;
}
