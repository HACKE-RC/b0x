import { getSandbox } from "@cloudflare/sandbox";
import {
  DEFAULT_SANDBOX_SLEEP_AFTER,
  DEFAULT_WORKSPACE_DIR,
  type CreateSandboxRequest,
  type CheckpointFileSnapshotEntry,
  type ExecRequest,
  type ExecResult,
  getSandboxTemplate,
  type JsonObject,
  type SandboxRecord,
} from "@b0x/shared";
import type { Env } from "./env";
import { createSandboxToken } from "./auth";
import { putArtifact } from "./artifacts";
import { Repository } from "./db";
import { HttpError } from "./http";
import { nowIso, randomId } from "./ids";

type SandboxApi = ReturnType<typeof getSandbox> & {
  exec(command: string, options?: Record<string, unknown>): Promise<{ stdout?: string; stderr?: string; exitCode?: number; success?: boolean }>;
  execStream(command: string, options?: Record<string, unknown>): Promise<ReadableStream<Uint8Array>>;
  mkdir(path: string, options?: Record<string, unknown>): Promise<unknown>;
  writeFile(path: string, content: string | Uint8Array, options?: Record<string, unknown>): Promise<unknown>;
  readFile(path: string): Promise<{ content?: string } | string>;
  listFiles(path: string): Promise<unknown[]>;
  destroy(): Promise<unknown>;
  terminal(request: Request, options?: Record<string, unknown>): Promise<Response>;
  startProcess(command: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
  listProcesses(): Promise<Array<Record<string, unknown>>>;
  createCodeContext(options: Record<string, unknown>): Promise<{ id: string }>;
  runCode(code: string, options?: Record<string, unknown>): Promise<Record<string, unknown>>;
  createBackup(options: Record<string, unknown>): Promise<Record<string, unknown>>;
  restoreBackup(backup: Record<string, unknown>): Promise<{ success?: boolean }>;
  exposePort(port: number, options?: Record<string, unknown>): Promise<{ url: string }>;
  getExposedPorts(hostname: string): Promise<unknown[]>;
};

export function sandboxBinding(env: Env, id: string, sleepAfter?: string): SandboxApi {
  return getSandbox(env.Sandbox, id, {
    normalizeId: true,
    sleepAfter: sleepAfter ?? env.DEFAULT_SANDBOX_SLEEP_AFTER ?? DEFAULT_SANDBOX_SLEEP_AFTER,
  } as never) as SandboxApi;
}

function publicBaseUrl(env: Env, requestUrl: string): string {
  return env.B0X_PUBLIC_BASE_URL || new URL(requestUrl).origin;
}

function maxCommandTimeoutMs(env: Env): number {
  return Number(env.MAX_COMMAND_TIMEOUT_MS ?? "600000");
}

function assertCommandTimeout(env: Env, timeoutMs?: number): void {
  const max = maxCommandTimeoutMs(env);
  if (timeoutMs && timeoutMs > max) {
    throw new HttpError(413, `Command timeout exceeds MAX_COMMAND_TIMEOUT_MS (${max})`);
  }
}

export async function createSandboxRecord(env: Env, input: CreateSandboxRequest, requestUrl: string): Promise<SandboxRecord> {
  const template = getSandboxTemplate(input.templateId);
  const now = nowIso();
  const record: SandboxRecord = {
    id: randomId("sbx"),
    name: input.name,
    status: input.wake ? "warming" : "created",
    workspaceDir: DEFAULT_WORKSPACE_DIR,
    metadata: {
      ...template.metadata,
      ...(input.metadata ?? {}),
      b0xTemplateId: template.id,
    },
    createdAt: now,
    updatedAt: now,
    sleepAfter: input.sleepAfter ?? env.DEFAULT_SANDBOX_SLEEP_AFTER ?? DEFAULT_SANDBOX_SLEEP_AFTER,
    previewHostname: env.PREVIEW_HOSTNAME,
  };
  const repo = new Repository(env);
  await repo.insertSandbox(record);
  await repo.insertEvent(record.id, "sandbox.created", "Sandbox record created", { name: record.name ?? null });
  if (input.wake) {
    await provisionSandbox(env, record, requestUrl);
    const updated = await repo.updateSandbox(record.id, { status: "ready", lastActiveAt: nowIso() });
    return updated ?? record;
  }
  return record;
}

export async function getSandboxOrThrow(env: Env, id: string): Promise<SandboxRecord> {
  const record = await new Repository(env).getSandbox(id);
  if (!record) throw new HttpError(404, "Sandbox not found");
  if (record.status === "destroyed") throw new HttpError(409, "Sandbox is destroyed");
  return record;
}

export async function provisionSandbox(env: Env, record: SandboxRecord, requestUrl: string): Promise<void> {
  const sandbox = sandboxBinding(env, record.id, record.sleepAfter);
  await sandbox.mkdir(record.workspaceDir, { recursive: true });
  await sandbox.mkdir(`${record.workspaceDir}/.b0x`, { recursive: true });
  const token = await createSandboxToken(env, record.id, ["browser:run"], 24 * 60 * 60);
  const config = {
    baseUrl: publicBaseUrl(env, requestUrl),
    sandboxId: record.id,
    token,
  };
  await sandbox.writeFile(`${record.workspaceDir}/.b0x/browser.json`, JSON.stringify(config, null, 2));
  const repo = new Repository(env);
  await repo.insertEvent(record.id, "sandbox.provisioned", "Sandbox bridge files written");

  if (!record.metadata.templateAppliedAt) {
    const templateId = typeof record.metadata.b0xTemplateId === "string" ? record.metadata.b0xTemplateId : undefined;
    const template = getSandboxTemplate(templateId);
    for (const file of template.starterFiles) {
      await sandbox.writeFile(file.path, file.content);
      if (file.executable) {
        await sandbox.exec(`chmod +x ${JSON.stringify(file.path)}`, { cwd: record.workspaceDir, origin: "internal" });
      }
    }
    for (const command of template.setupCommands) {
      await sandbox.exec(command, { cwd: record.workspaceDir, origin: "internal", timeout: 120000 });
    }
    await repo.updateSandbox(record.id, {
      metadata: {
        ...record.metadata,
        b0xTemplateId: template.id,
        templateAppliedAt: nowIso(),
      },
    });
    await repo.insertEvent(record.id, "sandbox.template_applied", `Applied ${template.name} template`, { templateId: template.id });
  }
}

export async function runExec(env: Env, record: SandboxRecord, input: ExecRequest, requestUrl: string, jobId?: string): Promise<ExecResult> {
  if (!input.command || typeof input.command !== "string") {
    throw new HttpError(400, "command is required");
  }
  assertCommandTimeout(env, input.timeoutMs);
  await provisionSandbox(env, record, requestUrl);
  const repo = new Repository(env);
  await repo.updateSandbox(record.id, { status: "ready", lastActiveAt: nowIso() });
  await repo.insertEvent(record.id, "exec.started", `Running command: ${input.command}`, { cwd: input.cwd ?? record.workspaceDir });
  const result = await sandboxBinding(env, record.id, record.sleepAfter).exec(input.command, {
    cwd: input.cwd ?? record.workspaceDir,
    timeout: input.timeoutMs,
    env: input.env,
  });
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  const response: ExecResult = {
    jobId,
    exitCode: result.exitCode ?? null,
    success: result.success ?? result.exitCode === 0,
    stdout,
    stderr,
  };
  if (input.persistOutput !== false && stdout) {
    const artifact = await putArtifact(env, {
      sandboxId: record.id,
      jobId,
      kind: "stdout",
      name: "stdout.txt",
      contentType: "text/plain; charset=utf-8",
      bytes: stdout,
    });
    response.stdoutArtifactId = artifact.id;
  }
  if (input.persistOutput !== false && stderr) {
    const artifact = await putArtifact(env, {
      sandboxId: record.id,
      jobId,
      kind: "stderr",
      name: "stderr.txt",
      contentType: "text/plain; charset=utf-8",
      bytes: stderr,
    });
    response.stderrArtifactId = artifact.id;
  }
  await repo.insertEvent(record.id, response.success ? "exec.succeeded" : "exec.failed", `Command exited with ${response.exitCode}`, {
    exitCode: response.exitCode,
  } as JsonObject);
  return response;
}

export async function runExecStream(env: Env, record: SandboxRecord, input: ExecRequest, requestUrl: string): Promise<Response> {
  if (!input.command || typeof input.command !== "string") {
    throw new HttpError(400, "command is required");
  }
  assertCommandTimeout(env, input.timeoutMs);
  await provisionSandbox(env, record, requestUrl);
  const repo = new Repository(env);
  await repo.updateSandbox(record.id, { status: "ready", lastActiveAt: nowIso() });
  await repo.insertEvent(record.id, "exec.stream_started", `Streaming command: ${input.command}`, { cwd: input.cwd ?? record.workspaceDir });
  const stream = await sandboxBinding(env, record.id, record.sleepAfter).execStream(input.command, {
    cwd: input.cwd ?? record.workspaceDir,
    timeout: input.timeoutMs,
    env: input.env,
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
    },
  });
}

export async function snapshotDirectory(env: Env, record: SandboxRecord, dir = record.workspaceDir): Promise<CheckpointFileSnapshotEntry[]> {
  const script = `python3 - <<'PY'
import hashlib, json, os
root = ${JSON.stringify(dir)}
out = []
for base, dirs, files in os.walk(root):
    dirs[:] = [d for d in dirs if d not in {'.git', 'node_modules', '.venv'}]
    for name in files:
        path = os.path.join(base, name)
        try:
            stat = os.stat(path)
            rel = os.path.relpath(path, root)
            h = hashlib.sha256()
            with open(path, 'rb') as f:
                for chunk in iter(lambda: f.read(1024 * 1024), b''):
                    h.update(chunk)
            out.append({'path': rel, 'size': stat.st_size, 'modifiedAt': stat.st_mtime, 'sha256': h.hexdigest()})
        except OSError:
            pass
print(json.dumps(sorted(out, key=lambda item: item['path'])))
PY`;
  const result = await sandboxBinding(env, record.id, record.sleepAfter).exec(script, {
    cwd: dir,
    timeout: 120000,
    origin: "internal",
  });
  if ((result.exitCode ?? 1) !== 0) {
    throw new HttpError(500, "Failed to snapshot checkpoint directory", { stderr: result.stderr ?? "" });
  }
  return JSON.parse(result.stdout ?? "[]") as CheckpointFileSnapshotEntry[];
}
