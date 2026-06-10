#!/usr/bin/env node
import { Command } from "commander";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { B0xClient } from "@b0x/sdk";
import type { BrowserStreamEvent } from "@b0x/sdk";

interface Config {
  baseUrl?: string;
  apiKey?: string;
}

const configPath = join(homedir(), ".config", "b0x", "config.json");
const cliDir = dirname(fileURLToPath(import.meta.url));

function loadConfig(): Config {
  try {
    return JSON.parse(readFileSync(configPath, "utf8")) as Config;
  } catch {
    return {};
  }
}

function saveConfig(config: Config): void {
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, JSON.stringify(config, null, 2));
}

function client(opts: { url?: string; apiKey?: string; adminToken?: string } = {}): B0xClient {
  const config = loadConfig();
  const baseUrl = opts.url ?? config.baseUrl;
  const apiKey = opts.apiKey ?? config.apiKey;
  if (!baseUrl) throw new Error("Missing b0x URL. Run `b0x auth login --url <url> --api-key <key>`.");
  const options: ConstructorParameters<typeof B0xClient>[0] = { baseUrl };
  if (apiKey) options.apiKey = apiKey;
  if (opts.adminToken) options.adminToken = opts.adminToken;
  return new B0xClient(options);
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function findRepoRoot(): string {
  let current = resolve(cliDir);
  for (let index = 0; index < 8; index += 1) {
    if (existsSync(join(current, "package.json")) && existsSync(join(current, "apps", "worker", "wrangler.jsonc"))) {
      return current;
    }
    current = dirname(current);
  }
  return process.cwd();
}

function runLocal(command: string, args: string[], options: { cwd?: string; input?: string } = {}): { ok: boolean; stdout: string; stderr: string; status: number | null } {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    input: options.input,
    encoding: "utf8",
    shell: false,
  });
  return {
    ok: result.status === 0,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    status: result.status,
  };
}

function printCommand(command: string, args: string[]): void {
  console.log([command, ...args.map((arg) => JSON.stringify(arg))].join(" "));
}

function decodeFile(path: string): string {
  return Buffer.from(readFileSync(path)).toString("base64");
}

async function printExecStream(response: Response): Promise<number> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Streaming response had no body");
  const decoder = new TextDecoder();
  let buffer = "";
  let exitCode = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice("data:".length).trim();
      if (!data || data === "[DONE]") continue;
      try {
        const event = JSON.parse(data) as { type?: string; data?: string; exitCode?: number; error?: string };
        if (event.type === "stdout" && event.data) process.stdout.write(event.data);
        if (event.type === "stderr" && event.data) process.stderr.write(event.data);
        if (event.type === "complete" && typeof event.exitCode === "number") exitCode = event.exitCode;
        if (event.type === "error") {
          process.stderr.write(`${event.error ?? event.data ?? "stream error"}\n`);
          exitCode = 1;
        }
      } catch {
        process.stdout.write(`${data}\n`);
      }
    }
  }
  return exitCode;
}

async function printBrowserStream(
  response: Response,
  options: { outputDir?: string; raw?: boolean } = {},
): Promise<void> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Streaming response had no body");
  if (options.outputDir) mkdirSync(options.outputDir, { recursive: true });
  const decoder = new TextDecoder();
  let buffer = "";
  let frames = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice("data:".length).trim();
      if (!data || data === "[DONE]") continue;
      const event = JSON.parse(data) as BrowserStreamEvent;
      if (event.type === "frame") {
        frames += 1;
        if (options.outputDir) {
          const ext = event.contentType === "image/png" ? "png" : "jpg";
          writeFileSync(join(options.outputDir, `frame-${String(event.frameId).padStart(5, "0")}.${ext}`), Buffer.from(event.data, "base64"));
        }
        if (options.raw) {
          console.log(JSON.stringify(event));
        } else {
          console.log(JSON.stringify({
            type: event.type,
            frameId: event.frameId,
            contentType: event.contentType,
            bytesBase64: event.data.length,
            metadata: event.metadata,
          }));
        }
      } else {
        console.log(JSON.stringify(event));
      }
    }
  }
  if (options.outputDir) process.stderr.write(`saved ${frames} frame(s) to ${options.outputDir}\n`);
}

async function runSmoke(opts: { url?: string; apiKey?: string; adminToken?: string; skipBrowser?: boolean; skipCheckpoint?: boolean; template?: string; json?: boolean }): Promise<void> {
  let smokeClient = client({ url: opts.url, apiKey: opts.apiKey, adminToken: opts.adminToken });
  const steps: Array<{ name: string; ok: boolean; detail?: unknown }> = [];
  let sandboxId: string | undefined;
  function record(name: string, detail?: unknown): void {
    steps.push({ name, ok: true, detail });
    if (!opts.json) console.log(`ok ${name}`);
  }

  const health = await smokeClient.health();
  record("health", health);

  if (!loadConfig().apiKey && !opts.apiKey && opts.adminToken) {
    const key = await smokeClient.createApiKey({ name: `smoke-${Date.now()}` });
    smokeClient = smokeClient.withApiKey(key.key);
    record("api-key", key.record.id);
  }

  const templates = await smokeClient.listTemplates();
  record("templates", templates.map((item) => item.id));

  const sandbox = await smokeClient.createSandbox({ name: `smoke-${Date.now()}`, templateId: opts.template as never, wake: true });
  sandboxId = sandbox.id;
  record("sandbox-create", sandbox);

  const exec = await smokeClient.exec(sandbox.id, { command: "python3 - <<'PY'\nprint('b0x-smoke')\nPY" });
  if (!exec.success || !exec.stdout.includes("b0x-smoke")) throw new Error(`exec smoke failed: ${exec.stderr || exec.stdout}`);
  record("exec", { exitCode: exec.exitCode });

  await smokeClient.writeFile(sandbox.id, { path: "/workspace/smoke.txt", content: "smoke-ok" });
  const file = await smokeClient.readFile(sandbox.id, "/workspace/smoke.txt");
  if (file.content !== "smoke-ok") throw new Error("file roundtrip failed");
  record("files", file.path);

  const artifact = await smokeClient.putArtifact({
    sandboxId: sandbox.id,
    name: "smoke.txt",
    kind: "upload",
    contentType: "text/plain",
    contentBase64: Buffer.from("artifact-ok").toString("base64"),
  });
  const artifactBytes = Buffer.from(await smokeClient.downloadArtifact(artifact.id)).toString("utf8");
  if (artifactBytes !== "artifact-ok") throw new Error("artifact roundtrip failed");
  record("artifacts", artifact.id);

  if (!opts.skipBrowser) {
    const inspected = await smokeClient.inspectBrowser({ url: "https://example.com", screenshot: true, includeLinks: true });
    if (!inspected.extract.title) throw new Error("browser inspect returned no title");
    record("browser", { title: inspected.extract.title, screenshotArtifact: inspected.screenshotArtifact?.id });
  }

  if (!opts.skipCheckpoint) {
    const checkpoint = await smokeClient.createCheckpoint(sandbox.id, { name: "smoke" });
    const diff = await smokeClient.diffCheckpoint(checkpoint.id, sandbox.id);
    record("checkpoint", { checkpoint: checkpoint.id, changed: diff.added.length + diff.modified.length + diff.deleted.length });
  }

  await smokeClient.destroySandbox(sandbox.id);
  record("sandbox-destroy", sandbox.id);

  if (opts.json) printJson({ ok: true, steps });
  else console.log("b0x smoke passed");

  void sandboxId;
}

const program = new Command();
program.name("b0x").description("Cloudflare-backed sandbox backend").version("0.1.0");

program.command("doctor")
  .description("check local b0x, Docker, and Wrangler prerequisites")
  .option("--json", "print machine-readable output")
  .action((opts) => {
    const root = findRepoRoot();
    const workerDir = join(root, "apps", "worker");
    const wranglerConfig = join(workerDir, "wrangler.jsonc");
    const checks = [
      { name: "repo", ok: existsSync(join(root, "package.json")), detail: root },
      { name: "worker-config", ok: existsSync(wranglerConfig), detail: wranglerConfig },
      { name: "node", ...runLocal("node", ["--version"]) },
      { name: "npm", ...runLocal("npm", ["--version"]) },
      { name: "wrangler", ...runLocal("npx", ["wrangler", "--version"], { cwd: root }) },
      { name: "wrangler-auth", ...runLocal("npx", ["wrangler", "whoami"], { cwd: workerDir }) },
      { name: "docker", ...runLocal("docker", ["info", "--format", "{{.ServerVersion}}"]) },
      { name: "docker-buildx", ...runLocal("docker", ["buildx", "version"]) },
    ].map((check) => ({
      name: check.name,
      ok: check.ok,
      detail: "detail" in check ? check.detail : (check.stdout || check.stderr).trim(),
      status: "status" in check ? check.status : undefined,
    }));
    if (opts.json) {
      printJson({ ok: checks.every((check) => check.ok), checks });
    } else {
      for (const check of checks) {
        console.log(`${check.ok ? "ok" : "fail"} ${check.name}${check.detail ? ` ${check.detail}` : ""}`);
      }
    }
    if (!checks.every((check) => check.ok)) process.exitCode = 1;
  });

const init = program.command("init");
init.command("cloudflare")
  .description("create the Cloudflare resources b0x expects")
  .option("--yes", "run resource creation commands")
  .option("--database <name>", "D1 database name", "b0x")
  .option("--bucket <name>", "R2 bucket name", "b0x-artifacts")
  .option("--queue <name>", "Queue name", "b0x-jobs")
  .option("--secrets-from-env", "write Wrangler secrets from same-named environment variables")
  .action((opts) => {
    const root = findRepoRoot();
    const workerDir = join(root, "apps", "worker");
    const commands: Array<[string, string[]]> = [
      ["npx", ["wrangler", "d1", "create", opts.database]],
      ["npx", ["wrangler", "r2", "bucket", "create", opts.bucket]],
      ["npx", ["wrangler", "queues", "create", opts.queue]],
      ["npx", ["wrangler", "secret", "put", "B0X_ADMIN_TOKEN"]],
      ["npx", ["wrangler", "secret", "put", "B0X_API_KEY_PEPPER"]],
    ];
    if (!opts.yes) {
      console.log("dry run; re-run with --yes to execute");
      for (const [command, args] of commands) printCommand(command, args);
      return;
    }
    for (const [command, args] of commands) {
      printCommand(command, args);
      const secretName = args[1] === "secret" && args[2] === "put" ? args[3] : undefined;
      if (secretName && !opts.secretsFromEnv) {
        console.log(`skip ${secretName}; run manually or pass --secrets-from-env`);
        continue;
      }
      const input = secretName ? `${process.env[secretName] ?? ""}\n` : undefined;
      if (secretName && !process.env[secretName]) {
        console.log(`skip ${secretName}; environment variable is not set`);
        continue;
      }
      const result = runLocal(command, args, { cwd: workerDir, input });
      if (result.stdout) process.stdout.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
      if (!result.ok) process.exit(result.status ?? 1);
    }
  });

program.command("deploy")
  .description("build and deploy b0x with Wrangler")
  .option("--dry-run", "run wrangler deploy dry-run after building")
  .option("--containers", "include container image validation on dry-run")
  .action((opts) => {
    const root = findRepoRoot();
    const script = opts.dryRun
      ? opts.containers
        ? ["run", "dry-run:containers", "-w", "@b0x/worker"]
        : ["run", "dry-run"]
      : ["run", "deploy"];
    const build = opts.dryRun && opts.containers ? runLocal("npm", ["run", "build"], { cwd: root }) : { ok: true, stdout: "", stderr: "", status: 0 };
    if (build.stdout) process.stdout.write(build.stdout);
    if (build.stderr) process.stderr.write(build.stderr);
    if (!build.ok) process.exit(build.status ?? 1);
    const result = runLocal("npm", script, { cwd: root });
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (!result.ok) process.exit(result.status ?? 1);
  });

program.command("smoke")
  .description("run an end-to-end b0x API smoke test against a deployed Worker")
  .option("--url <url>")
  .option("--api-key <key>")
  .option("--admin-token <token>")
  .option("--template <id>", "sandbox template", "python")
  .option("--skip-browser", "skip Cloudflare Browser Rendering smoke")
  .option("--skip-checkpoint", "skip R2 backup/checkpoint smoke")
  .option("--json", "print machine-readable output")
  .action(async (opts) => runSmoke(opts));

const template = program.command("template");
template.command("list").action(async () => printJson(await client().listTemplates()));

const auth = program.command("auth");
auth.command("login")
  .requiredOption("--url <url>")
  .requiredOption("--api-key <key>")
  .action((opts) => {
    saveConfig({ baseUrl: opts.url, apiKey: opts.apiKey });
    console.log(`saved credentials to ${configPath}`);
  });

auth.command("create-key")
  .requiredOption("--url <url>")
  .requiredOption("--admin-token <token>")
  .option("--name <name>", "key name", "default")
  .action(async (opts) => printJson(await client({ url: opts.url, adminToken: opts.adminToken }).createApiKey({ name: opts.name })));

const sandbox = program.command("sandbox");
sandbox.command("create")
  .option("--name <name>")
  .option("--template <id>", "sandbox template")
  .option("--wake", "start/provision immediately")
  .action(async (opts) => printJson(await client().createSandbox({ name: opts.name, templateId: opts.template, wake: !!opts.wake })));
sandbox.command("list").action(async () => printJson(await client().listSandboxes()));
sandbox.command("info <id>").action(async (id) => printJson(await client().getSandbox(id)));
sandbox.command("wake <id>").action(async (id) => printJson(await client().wakeSandbox(id)));
sandbox.command("destroy <id>").action(async (id) => printJson(await client().destroySandbox(id)));

program.command("exec <id> <command...>")
  .option("--cwd <cwd>")
  .option("--timeout-ms <ms>")
  .option("--stream", "stream stdout/stderr over SSE")
  .action(async (id, commandParts: string[], opts) => {
    const request = {
      command: commandParts.join(" "),
    } as { command: string; cwd?: string; timeoutMs?: number };
    if (opts.cwd) request.cwd = opts.cwd;
    if (opts.timeoutMs) request.timeoutMs = Number(opts.timeoutMs);
    if (opts.stream) {
      process.exitCode = await printExecStream(await client().execStream(id, request));
      return;
    }
    const result = await client().exec(id, request);
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    process.exitCode = result.exitCode ?? (result.success ? 0 : 1);
  });

program.command("sh <id>")
  .option("--cols <cols>", "terminal columns", "100")
  .option("--rows <rows>", "terminal rows", "30")
  .action((id, opts) => {
    const cfg = loadConfig();
    if (!cfg.apiKey) throw new Error("Missing API key");
    const ws = new WebSocket(client().terminalUrl(id, Number(opts.cols), Number(opts.rows)), {
      headers: { Authorization: `Bearer ${cfg.apiKey}` },
    });
    const stdin = process.stdin;
    const raw = stdin.isTTY;
    ws.on("open", () => {
      if (raw) stdin.setRawMode(true);
      stdin.resume();
      stdin.on("data", (chunk) => ws.send(chunk));
    });
    ws.on("message", (data) => {
      if (typeof data === "string" || Buffer.isBuffer(data)) process.stdout.write(data);
      else if (data instanceof ArrayBuffer) process.stdout.write(Buffer.from(data));
      else process.stdout.write(Buffer.concat(data));
    });
    ws.on("close", () => {
      if (raw) stdin.setRawMode(false);
      process.exit(0);
    });
  });

const file = program.command("file");
file.command("ls <id> [path]").action(async (id, path = "/workspace") => printJson(await client().listFiles(id, path)));
file.command("cat <id> <path>").action(async (id, path) => {
  const res = await client().readFile(id, path);
  process.stdout.write(res.content);
});
file.command("write <id> <remotePath> <content>").action(async (id, remotePath, content) => printJson(await client().writeFile(id, { path: remotePath, content })));
file.command("push <id> <localPath> <remotePath>").action(async (id, localPath, remotePath) => {
  printJson(await client().writeFile(id, { path: remotePath, content: decodeFile(localPath), encoding: "base64" }));
});
file.command("pull <id> <remotePath> <localPath>").action(async (id, remotePath, localPath) => {
  const res = await client().readFile(id, remotePath, "base64");
  writeFileSync(localPath, Buffer.from(res.content, "base64"));
});

const proc = program.command("proc");
proc.command("start <id> <command...>").action(async (id, commandParts) => printJson(await client().startProcess(id, { command: commandParts.join(" ") })));
proc.command("list <id>").action(async (id) => printJson(await client().listProcesses(id)));
proc.command("logs <id> <processId>").action(async (id, processId) => printJson(await client().processLogs(id, processId)));
proc.command("kill <id> <processId>").option("--signal <signal>", "signal", "SIGTERM").action(async (id, processId, opts) => printJson(await client().killProcess(id, processId, opts.signal)));

const checkpoint = program.command("checkpoint");
checkpoint.command("create <id>").option("--name <name>").option("--dir <dir>").action(async (id, opts) => printJson(await client().createCheckpoint(id, { name: opts.name, dir: opts.dir })));
checkpoint.command("list").option("--sandbox <id>").action(async (opts) => printJson(await client().listCheckpoints(opts.sandbox)));
checkpoint.command("diff <checkpointId>").option("--sandbox <id>").action(async (id, opts) => printJson(await client().diffCheckpoint(id, opts.sandbox)));
checkpoint.command("restore <checkpointId>").option("--name <name>").action(async (id, opts) => printJson(await client().restoreCheckpoint(id, { name: opts.name })));
checkpoint.command("delete <checkpointId>").action(async (id) => printJson(await client().deleteCheckpoint(id)));

const artifact = program.command("artifact");
artifact.command("put <localPath>").option("--name <name>").option("--sandbox <id>").action(async (localPath, opts) => {
  printJson(await client().putArtifact({ name: opts.name ?? localPath.split("/").pop() ?? "artifact", sandboxId: opts.sandbox, contentBase64: decodeFile(localPath) }));
});
artifact.command("list").option("--sandbox <id>").action(async (opts) => printJson(await client().listArtifacts(opts.sandbox)));
artifact.command("get <id> <output>").action(async (id, output) => writeFileSync(output, Buffer.from(await client().downloadArtifact(id))));
artifact.command("share <id>").action(async (id) => printJson(await client().shareArtifact(id)));
artifact.command("rm <id>").action(async (id) => printJson(await client().deleteArtifact(id)));

const browser = program.command("browser");
browser.command("new").option("--sandbox <id>").action(async (opts) => printJson(await client().createBrowserSession({ sandboxId: opts.sandbox })));
browser.command("list").option("--sandbox <id>").action(async (opts) => printJson(await client().listBrowserSessions(opts.sandbox)));
browser.command("goto <sessionId> <url>").action(async (id, url) => printJson(await client().goto(id, { url })));
browser.command("screenshot <sessionId>").option("--output <file>").action(async (id, opts) => {
  const record = await client().screenshot(id);
  if (opts.output) writeFileSync(opts.output, Buffer.from(await client().downloadArtifact(record.id)));
  else printJson(record);
});
browser.command("pdf <sessionId>").option("--output <file>").action(async (id, opts) => {
  const record = await client().pdf(id);
  if (opts.output) writeFileSync(opts.output, Buffer.from(await client().downloadArtifact(record.id)));
  else printJson(record);
});
browser.command("extract <sessionId>").option("--selector <selector>").action(async (id, opts) => printJson(await client().extract(id, { selector: opts.selector, includeLinks: true })));
browser.command("evaluate <sessionId> <expression>").action(async (id, expression) => printJson(await client().evaluate(id, { expression })));
browser.command("stream <sessionId>")
  .option("--url <url>", "navigate before streaming")
  .option("--frames <count>", "stop after this many frames")
  .option("--duration-ms <ms>", "maximum stream duration")
  .option("--format <format>", "jpeg or png", "jpeg")
  .option("--quality <number>", "jpeg quality 0-100")
  .option("--width <px>", "maximum frame width")
  .option("--height <px>", "maximum frame height")
  .option("--every-nth-frame <count>", "send every Nth frame")
  .option("--output-dir <dir>", "write frames to a directory")
  .option("--raw", "print full JSON events, including base64 frame data")
  .action(async (id, opts) => {
    const response = await client().streamBrowser(id, {
      url: opts.url,
      format: opts.format === "png" ? "png" : "jpeg",
      quality: opts.quality ? Number(opts.quality) : undefined,
      maxWidth: opts.width ? Number(opts.width) : undefined,
      maxHeight: opts.height ? Number(opts.height) : undefined,
      everyNthFrame: opts.everyNthFrame ? Number(opts.everyNthFrame) : undefined,
      maxFrames: opts.frames ? Number(opts.frames) : undefined,
      durationMs: opts.durationMs ? Number(opts.durationMs) : undefined,
    });
    await printBrowserStream(response, { outputDir: opts.outputDir, raw: opts.raw === true });
  });
browser.command("inspect <url>")
  .option("--no-screenshot", "skip screenshot artifact")
  .option("--pdf", "also capture PDF artifact")
  .option("--selector <selector>")
  .action(async (url, opts) => printJson(await client().inspectBrowser({
    url,
    selector: opts.selector,
    screenshot: opts.screenshot,
    pdf: !!opts.pdf,
    includeLinks: true,
  })));
browser.command("close <sessionId>").action(async (id) => printJson(await client().closeBrowserSession(id)));

const job = program.command("job");
job.command("list").option("--sandbox <id>").action(async (opts) => printJson(await client().listJobs(opts.sandbox)));
job.command("get <id>").action(async (id) => printJson(await client().getJob(id)));

const event = program.command("event");
event.command("list").option("--sandbox <id>").action(async (opts) => printJson(await client().listEvents(opts.sandbox)));

program.command("cleanup")
  .description("delete expired artifacts, destroyed sandbox records, and old events")
  .option("--url <url>")
  .requiredOption("--admin-token <token>")
  .action(async (opts) => printJson(await client({ url: opts.url, adminToken: opts.adminToken }).cleanup()));

program.parseAsync().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
