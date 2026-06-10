import { B0xClient } from "@b0x/sdk";
import type {
  ArtifactRecord,
  BrowserSessionRecord,
  BrowserStreamEvent,
  CheckpointRecord,
  EventRecord,
  FileEntry,
  JobRecord,
  SandboxRecord,
  SandboxTemplate,
} from "@b0x/shared";
import "./style.css";

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("missing app root");
const appRoot = app;

interface State {
  baseUrl: string;
  apiKey: string;
  selectedSandboxId: string;
  templates: SandboxTemplate[];
  sandboxes: SandboxRecord[];
  artifacts: ArtifactRecord[];
  checkpoints: CheckpointRecord[];
  jobs: JobRecord[];
  events: EventRecord[];
  browsers: BrowserSessionRecord[];
  files: FileEntry[];
  filePath: string;
  fileContent: string;
  output: string;
  busy: boolean;
  browserStreamActive: boolean;
  browserStreamFrame: string;
  browserStreamFrames: number;
  browserStreamStatus: string;
}

function defaultBaseUrl(): string {
  const saved = localStorage.getItem("b0x.baseUrl");
  if (saved) return saved;
  const configured = import.meta.env.VITE_B0X_URL as string | undefined;
  if (configured) return configured;
  if (["localhost", "127.0.0.1", "::1"].includes(location.hostname)) return "";
  return location.origin;
}

const state: State = {
  baseUrl: defaultBaseUrl(),
  apiKey: localStorage.getItem("b0x.apiKey") ?? "",
  selectedSandboxId: localStorage.getItem("b0x.selectedSandboxId") ?? "",
  templates: [],
  sandboxes: [],
  artifacts: [],
  checkpoints: [],
  jobs: [],
  events: [],
  browsers: [],
  files: [],
  filePath: "/workspace",
  fileContent: "",
  output: "",
  busy: false,
  browserStreamActive: false,
  browserStreamFrame: "",
  browserStreamFrames: 0,
  browserStreamStatus: "idle",
};

let browserStreamAbort: AbortController | undefined;

function b0x(): B0xClient {
  return new B0xClient({ baseUrl: state.baseUrl, apiKey: state.apiKey });
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;");
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function selectedSandbox(): SandboxRecord | undefined {
  return state.sandboxes.find((sandbox) => sandbox.id === state.selectedSandboxId);
}

function setOutput(value: unknown): void {
  state.output = typeof value === "string" ? value : json(value);
  render();
}

function setBusy(busy: boolean): void {
  state.busy = busy;
  render();
}

async function runAction<T>(action: () => Promise<T>): Promise<T | undefined> {
  setBusy(true);
  try {
    const result = await action();
    setOutput(result ?? "ok");
    return result;
  } catch (error) {
    setOutput(error instanceof Error ? error.message : String(error));
    return undefined;
  } finally {
    setBusy(false);
  }
}

async function refresh(): Promise<void> {
  if (!state.baseUrl || !state.apiKey) {
    state.output = "Enter a b0x API URL and API key, then Save.";
    render();
    return;
  }
  await runAction(async () => {
    const client = b0x();
    const [templates, sandboxes, artifacts, checkpoints, jobs, events, browsers] = await Promise.all([
      client.listTemplates(),
      client.listSandboxes(),
      client.listArtifacts(),
      client.listCheckpoints(),
      client.listJobs(),
      client.listEvents(),
      client.listBrowserSessions(),
    ]);
    state.templates = templates;
    state.sandboxes = sandboxes;
    state.artifacts = artifacts;
    state.checkpoints = checkpoints;
    state.jobs = jobs;
    state.events = events;
    state.browsers = browsers;
    if (!state.selectedSandboxId && sandboxes[0]) state.selectedSandboxId = sandboxes[0].id;
    localStorage.setItem("b0x.selectedSandboxId", state.selectedSandboxId);
    if (state.selectedSandboxId) await loadFiles(state.filePath, false);
    return {
      sandboxes: sandboxes.length,
      artifacts: artifacts.length,
      checkpoints: checkpoints.length,
      jobs: jobs.length,
      events: events.length,
    };
  });
}

async function loadFiles(path = "/workspace", shouldRender = true): Promise<void> {
  if (!state.selectedSandboxId) return;
  const response = await b0x().listFiles(state.selectedSandboxId, path);
  state.filePath = response.path;
  state.files = response.files;
  if (shouldRender) render();
}

function rowMeta(parts: Array<string | undefined>): string {
  return parts.filter(Boolean).map(escapeHtml).join(" · ");
}

function renderSandboxes(): string {
  const rows = state.sandboxes.map((sandbox) => {
    const selected = sandbox.id === state.selectedSandboxId ? " selected" : "";
    const template = typeof sandbox.metadata.b0xTemplateId === "string" ? sandbox.metadata.b0xTemplateId : "blank";
    return `
      <button class="list-row${selected}" data-select-sandbox="${escapeHtml(sandbox.id)}">
        <span>
          <strong>${escapeHtml(sandbox.name || sandbox.id)}</strong>
          <small>${rowMeta([sandbox.id, sandbox.status, template])}</small>
        </span>
        <span class="status">${escapeHtml(sandbox.status)}</span>
      </button>`;
  }).join("");
  return rows || `<div class="empty">No sandboxes</div>`;
}

function renderFiles(): string {
  const rows = state.files.map((file) => `
    <button class="list-row" data-file-path="${escapeHtml(file.path)}" data-file-type="${escapeHtml(file.type)}">
      <span>
        <strong>${escapeHtml(file.name)}</strong>
        <small>${rowMeta([file.path, file.type, file.size ? `${file.size} bytes` : undefined])}</small>
      </span>
    </button>
  `).join("");
  return rows || `<div class="empty">No files loaded</div>`;
}

function renderArtifacts(): string {
  return state.artifacts.map((artifact) => `
    <div class="list-row">
      <span>
        <strong>${escapeHtml(artifact.name)}</strong>
        <small>${rowMeta([artifact.id, artifact.kind, artifact.size ? `${artifact.size} bytes` : undefined])}</small>
      </span>
      <span class="actions">
        <button data-download-artifact="${escapeHtml(artifact.id)}">Open</button>
        <button data-share-artifact="${escapeHtml(artifact.id)}">Share</button>
        <button data-delete-artifact="${escapeHtml(artifact.id)}">Delete</button>
      </span>
    </div>
  `).join("") || `<div class="empty">No artifacts</div>`;
}

function renderCheckpoints(): string {
  return state.checkpoints.map((checkpoint) => `
    <div class="list-row">
      <span>
        <strong>${escapeHtml(checkpoint.name || checkpoint.id)}</strong>
        <small>${rowMeta([checkpoint.id, checkpoint.sandboxId, checkpoint.dir])}</small>
      </span>
      <span class="actions">
        <button data-diff-checkpoint="${escapeHtml(checkpoint.id)}">Diff</button>
        <button data-restore-checkpoint="${escapeHtml(checkpoint.id)}">Restore</button>
      </span>
    </div>
  `).join("") || `<div class="empty">No checkpoints</div>`;
}

function renderJobs(): string {
  return state.jobs.map((job) => `
    <div class="timeline-item">
      <strong>${escapeHtml(job.type)} / ${escapeHtml(job.status)}</strong>
      <small>${rowMeta([job.id, job.sandboxId, job.updatedAt])}</small>
    </div>
  `).join("") || `<div class="empty">No jobs</div>`;
}

function renderEvents(): string {
  return state.events.map((event) => `
    <div class="timeline-item">
      <strong>${escapeHtml(event.kind)}</strong>
      <span>${escapeHtml(event.message)}</span>
      <small>${rowMeta([event.sandboxId, event.createdAt])}</small>
    </div>
  `).join("") || `<div class="empty">No events</div>`;
}

function renderBrowsers(): string {
  return state.browsers.map((browser) => `
    <div class="list-row">
      <span>
        <strong>${escapeHtml(browser.id)}</strong>
        <small>${rowMeta([browser.status, browser.currentUrl, browser.sandboxId])}</small>
      </span>
      <span class="actions">
        <button data-close-browser="${escapeHtml(browser.id)}">Close</button>
      </span>
    </div>
  `).join("") || `<div class="empty">No browser sessions</div>`;
}

function statusCount(status: SandboxRecord["status"]): number {
  return state.sandboxes.filter((sandbox) => sandbox.status === status).length;
}

function runningJobs(): number {
  return state.jobs.filter((job) => job.status === "running" || job.status === "queued").length;
}

function browserArtifacts(): number {
  return state.artifacts.filter((artifact) => artifact.kind === "screenshot" || artifact.kind === "pdf").length;
}

function openBrowsers(): number {
  return state.browsers.filter((browser) => browser.status === "open").length;
}

function renderTopology(): string {
  const nodes = [
    {
      label: "Worker API",
      value: state.apiKey ? "linked" : "locked",
      detail: state.baseUrl.replace(/^https?:\/\//, "") || "no endpoint",
      tone: state.apiKey ? "live" : "idle",
    },
    {
      label: "Queue",
      value: `${runningJobs()} active`,
      detail: `${state.jobs.length} jobs in ledger`,
      tone: runningJobs() > 0 ? "work" : "idle",
    },
    {
      label: "Containers",
      value: `${statusCount("ready")} ready`,
      detail: `${state.sandboxes.length} sandboxes`,
      tone: statusCount("ready") > 0 ? "live" : "idle",
    },
    {
      label: "Browser",
      value: `${openBrowsers()} open`,
      detail: `${state.browsers.length} sessions`,
      tone: openBrowsers() > 0 ? "work" : "idle",
    },
    {
      label: "R2",
      value: `${state.artifacts.length} objects`,
      detail: `${browserArtifacts()} captures`,
      tone: state.artifacts.length > 0 ? "store" : "idle",
    },
    {
      label: "D1",
      value: `${state.events.length} events`,
      detail: `${state.checkpoints.length} restore points`,
      tone: state.events.length > 0 || state.checkpoints.length > 0 ? "store" : "idle",
    },
  ];

  return nodes.map((node, index) => `
    <div class="topology-node ${node.tone}">
      <span class="node-index">${String(index + 1).padStart(2, "0")}</span>
      <span class="node-label">${escapeHtml(node.label)}</span>
      <strong>${escapeHtml(node.value)}</strong>
      <small>${escapeHtml(node.detail)}</small>
    </div>
  `).join("");
}

function renderMetrics(): string {
  const metrics = [
    { label: "Ready boxes", value: statusCount("ready"), detail: `${state.sandboxes.length} total sandboxes` },
    { label: "Queued work", value: runningJobs(), detail: `${state.jobs.length} jobs tracked` },
    { label: "R2 objects", value: state.artifacts.length, detail: `${browserArtifacts()} browser captures` },
    { label: "Restore points", value: state.checkpoints.length, detail: "R2-backed checkpoints" },
  ];
  return metrics.map((metric) => `
    <div class="metric-card">
      <span>${escapeHtml(metric.label)}</span>
      <strong>${metric.value}</strong>
      <small>${escapeHtml(metric.detail)}</small>
    </div>
  `).join("");
}

function renderRecentActivity(): string {
  const combined = [
    ...state.jobs.slice(0, 4).map((job) => ({
      title: `${job.type} / ${job.status}`,
      meta: rowMeta([job.id, job.sandboxId, job.updatedAt]),
      kind: "job",
    })),
    ...state.events.slice(0, 5).map((event) => ({
      title: event.kind,
      meta: rowMeta([event.message, event.createdAt]),
      kind: "event",
    })),
  ].slice(0, 7);
  return combined.map((item) => `
    <div class="activity-row ${escapeHtml(item.kind)}">
      <strong>${escapeHtml(item.title)}</strong>
      <small>${item.meta}</small>
    </div>
  `).join("") || `<div class="empty">No activity yet</div>`;
}

function render(): void {
  const sandbox = selectedSandbox();
  const selectedTemplate = typeof sandbox?.metadata.b0xTemplateId === "string" ? sandbox.metadata.b0xTemplateId : "blank";
  appRoot.innerHTML = `
    <main class="dashboard-shell">
      <aside class="sidebar">
        <div class="brand-block">
          <div class="brand-mark">cf</div>
          <div>
            <h1>b0x</h1>
            <p>Cloudflare sandbox control plane</p>
          </div>
        </div>

        <nav class="nav-stack" aria-label="Dashboard sections">
          <a class="nav-item active" href="#workbench"><span></span>Workbench</a>
          <a class="nav-item" href="#sandboxes"><span></span>Sandboxes</a>
          <a class="nav-item" href="#artifacts"><span></span>Artifacts</a>
          <a class="nav-item" href="#activity"><span></span>Activity</a>
        </nav>

        <section class="sidebar-card connection-card">
          <h2>Endpoint</h2>
          <label>API URL <input id="baseUrl" value="${escapeHtml(state.baseUrl)}"></label>
          <label>API key <input id="apiKey" value="${escapeHtml(state.apiKey)}" type="password"></label>
          <button id="save">Save credentials</button>
        </section>

        <section class="sidebar-card" id="sandboxes">
          <div class="section-head">
            <h2>Sandboxes</h2>
            <span>${state.sandboxes.length}</span>
          </div>
          <div class="sandbox-list">${renderSandboxes()}</div>
        </section>
      </aside>

      <section class="main-stage">
        <header class="command-header">
          <div>
            <span class="eyebrow">Active runtime</span>
            <h2>${escapeHtml(sandbox?.name || sandbox?.id || "No sandbox selected")}</h2>
            <p>${sandbox ? rowMeta([sandbox.id, sandbox.status, selectedTemplate, sandbox.updatedAt]) : "Create or select a sandbox to run commands, inspect files, and capture browser output."}</p>
          </div>
          <div class="header-actions">
            <button id="refresh" ${state.busy ? "disabled" : ""}>Refresh</button>
            <button id="wakeSandbox" ${sandbox ? "" : "disabled"}>Wake</button>
            <button id="destroySandbox" ${sandbox ? "" : "disabled"}>Destroy</button>
          </div>
        </header>

        <section class="topology-strip" aria-label="Cloudflare backend topology">
          ${renderTopology()}
        </section>

        <div class="ops-strip">
          ${renderMetrics()}
        </div>

        <div class="workbench-grid" id="workbench">
          <section class="panel terminal-panel">
            <div class="panel-head">
              <div>
                <h3>Command stream</h3>
                <p>Run container commands and inspect stdout/stderr without leaving the dashboard.</p>
              </div>
              <label class="inline"><input id="execStream" type="checkbox"> stream</label>
            </div>
            <div class="command-row">
              <input id="execCommand" value="python3 --version">
              <button id="runExec" ${sandbox ? "" : "disabled"}>Run</button>
            </div>
            <pre id="output">${escapeHtml(state.output || "Enter a b0x API key, then Save.")}</pre>
          </section>

          <section class="panel files-panel">
            <div class="panel-head">
              <div>
                <h3>Workspace files</h3>
                <p>${escapeHtml(state.filePath)}</p>
              </div>
            </div>
            <div class="file-controls">
              <input id="filePath" value="${escapeHtml(state.filePath)}">
              <button id="loadFiles" ${sandbox ? "" : "disabled"}>List</button>
              <button id="readFile" ${sandbox ? "" : "disabled"}>Read</button>
              <button id="writeFile" ${sandbox ? "" : "disabled"}>Write</button>
            </div>
            <textarea id="fileContent" placeholder="file content">${escapeHtml(state.fileContent)}</textarea>
            <div class="list compact">${renderFiles()}</div>
          </section>

          <section class="panel browser-panel">
            <div class="panel-head">
              <div>
                <h3>Browser stream</h3>
                <p>Live CDP screencast frames from Cloudflare Browser Rendering, with inspect and evaluate controls.</p>
              </div>
            </div>
            <div class="browser-live">
              <div class="live-screen">
                ${state.browserStreamFrame
                  ? `<img id="browserStreamFrame" src="${escapeHtml(state.browserStreamFrame)}" alt="Live browser stream frame">`
                  : `<div id="browserStreamPlaceholder" class="live-placeholder">No live stream</div>`}
              </div>
              <div class="live-footer">
                <span id="browserStreamStatus">${escapeHtml(state.browserStreamStatus)}</span>
                <span><strong id="browserStreamCount">${state.browserStreamFrames}</strong> frames</span>
              </div>
            </div>
            <div class="split-controls">
              <input id="browserUrl" value="https://example.com">
              <button id="inspectBrowser">Inspect</button>
            </div>
            <div class="split-controls">
              <button id="streamBrowser">${state.browserStreamActive ? "Streaming" : "Start stream"}</button>
              <button id="stopBrowserStream" ${state.browserStreamActive ? "" : "disabled"}>Stop</button>
            </div>
            <div class="split-controls">
              <input id="browserExpression" value="document.title">
              <button id="evalBrowser">Evaluate</button>
            </div>
            <div class="list compact">${renderBrowsers()}</div>
          </section>

          <section class="panel checkpoints-panel">
            <div class="panel-head">
              <div>
                <h3>Checkpoint ledger</h3>
                <p>Create restore points and compare filesystem drift.</p>
              </div>
            </div>
            <div class="split-controls">
              <input id="checkpointName" placeholder="checkpoint name">
              <button id="createCheckpoint" ${sandbox ? "" : "disabled"}>Create</button>
            </div>
            <div class="list compact">${renderCheckpoints()}</div>
          </section>
        </div>
      </section>

      <aside class="right-rail">
        <section class="rail-card create-box">
          <div class="section-head">
            <h2>New sandbox</h2>
            <span>template</span>
          </div>
          <div class="create-grid">
            <input id="sandboxName" placeholder="sandbox name">
            <select id="sandboxTemplate">
              ${state.templates.length === 0 ? `<option value="">Templates load after auth</option>` : ""}
              ${state.templates.map((template) => `<option value="${escapeHtml(template.id)}">${escapeHtml(template.name)}</option>`).join("")}
            </select>
            <button id="createSandbox" ${state.apiKey ? "" : "disabled"}>Create</button>
          </div>
        </section>

        <section class="rail-card" id="artifacts">
          <div class="section-head">
            <h2>Artifacts</h2>
            <span>${state.artifacts.length}</span>
          </div>
          <div class="list compact">${renderArtifacts()}</div>
        </section>

        <section class="rail-card" id="activity">
          <div class="section-head">
            <h2>Activity</h2>
            <span>${state.events.length + state.jobs.length}</span>
          </div>
          <div class="activity-list">${renderRecentActivity()}</div>
        </section>
      </aside>
    </main>
  `;
}

async function streamExec(command: string): Promise<void> {
  if (!state.selectedSandboxId) return;
  const response = await b0x().execStream(state.selectedSandboxId, { command });
  const reader = response.body?.getReader();
  if (!reader) throw new Error("No stream body");
  const decoder = new TextDecoder();
  state.output = "";
  render();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice("data:".length).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const event = JSON.parse(payload) as { type?: string; data?: string; error?: string; exitCode?: number };
        if ((event.type === "stdout" || event.type === "stderr") && event.data) state.output += event.data;
        if (event.type === "error") state.output += `\n${event.error ?? event.data ?? "stream error"}\n`;
        if (event.type === "complete") state.output += `\n[exit ${event.exitCode ?? 0}]\n`;
      } catch {
        state.output += `${payload}\n`;
      }
      const out = document.querySelector<HTMLPreElement>("#output");
      if (out) {
        out.textContent = state.output;
        out.scrollTop = out.scrollHeight;
      }
    }
  }
}

function updateBrowserStreamDom(): void {
  const status = document.querySelector<HTMLElement>("#browserStreamStatus");
  const count = document.querySelector<HTMLElement>("#browserStreamCount");
  const screen = document.querySelector<HTMLElement>(".live-screen");
  if (status) status.textContent = state.browserStreamStatus;
  if (count) count.textContent = String(state.browserStreamFrames);
  if (!screen || !state.browserStreamFrame) return;
  const image = document.querySelector<HTMLImageElement>("#browserStreamFrame");
  if (image) {
    image.src = state.browserStreamFrame;
  } else {
    screen.innerHTML = `<img id="browserStreamFrame" src="${escapeHtml(state.browserStreamFrame)}" alt="Live browser stream frame">`;
  }
}

async function browserStreamSession(): Promise<BrowserSessionRecord> {
  const existing = state.browsers.find((browser) => browser.status === "open");
  if (existing) return existing;
  return b0x().createBrowserSession({
    sandboxId: state.selectedSandboxId || undefined,
    metadata: { source: "admin-stream" },
  });
}

async function streamBrowserLive(): Promise<void> {
  if (!state.baseUrl || !state.apiKey) throw new Error("Enter a b0x API URL and API key first");
  browserStreamAbort?.abort();
  const abort = new AbortController();
  browserStreamAbort = abort;
  state.browserStreamActive = true;
  state.browserStreamFrame = "";
  state.browserStreamFrames = 0;
  state.browserStreamStatus = "connecting";
  render();

  try {
    const session = await browserStreamSession();
    const url = document.querySelector<HTMLInputElement>("#browserUrl")?.value || "https://example.com";
    const response = await b0x().streamBrowser(session.id, {
      url,
      format: "jpeg",
      quality: 72,
      maxWidth: 1280,
      maxHeight: 720,
      everyNthFrame: 1,
      durationMs: 300000,
    }, { signal: abort.signal });
    const reader = response.body?.getReader();
    if (!reader) throw new Error("No browser stream body");
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice("data:".length).trim();
        if (!payload) continue;
        const event = JSON.parse(payload) as BrowserStreamEvent;
        if (event.type === "frame") {
          state.browserStreamFrame = `data:${event.contentType};base64,${event.data}`;
          state.browserStreamFrames = event.frameId;
          state.browserStreamStatus = "streaming";
          updateBrowserStreamDom();
        } else if (event.type === "start" || event.type === "navigated") {
          state.browserStreamStatus = event.type === "start" ? "streaming" : `navigated ${event.url}`;
          updateBrowserStreamDom();
        } else if (event.type === "complete") {
          state.browserStreamStatus = `complete (${event.frames} frames)`;
          updateBrowserStreamDom();
        } else if (event.type === "error") {
          throw new Error(event.error);
        }
      }
    }
  } catch (error) {
    if (!abort.signal.aborted) {
      state.browserStreamStatus = error instanceof Error ? error.message : String(error);
    }
  } finally {
    if (browserStreamAbort === abort) browserStreamAbort = undefined;
    state.browserStreamActive = false;
    if (abort.signal.aborted) state.browserStreamStatus = "stopped";
    updateBrowserStreamDom();
    state.browsers = state.apiKey ? await b0x().listBrowserSessions().catch(() => state.browsers) : state.browsers;
    render();
  }
}

appRoot.addEventListener("click", (event) => {
  const target = event.target as HTMLElement;
  const selected = target.closest<HTMLElement>("[data-select-sandbox]")?.dataset.selectSandbox;
  const filePath = target.closest<HTMLElement>("[data-file-path]")?.dataset.filePath;
  const fileType = target.closest<HTMLElement>("[data-file-path]")?.dataset.fileType;
  const downloadArtifact = target.closest<HTMLElement>("[data-download-artifact]")?.dataset.downloadArtifact;
  const shareArtifact = target.closest<HTMLElement>("[data-share-artifact]")?.dataset.shareArtifact;
  const deleteArtifact = target.closest<HTMLElement>("[data-delete-artifact]")?.dataset.deleteArtifact;
  const diffCheckpoint = target.closest<HTMLElement>("[data-diff-checkpoint]")?.dataset.diffCheckpoint;
  const restoreCheckpoint = target.closest<HTMLElement>("[data-restore-checkpoint]")?.dataset.restoreCheckpoint;
  const closeBrowser = target.closest<HTMLElement>("[data-close-browser]")?.dataset.closeBrowser;

  if (selected) {
    state.selectedSandboxId = selected;
    localStorage.setItem("b0x.selectedSandboxId", selected);
    void runAction(async () => {
      await loadFiles("/workspace", false);
      return selectedSandbox();
    });
  }
  if (filePath) {
    state.filePath = filePath;
    if (fileType === "directory") void runAction(async () => {
      await loadFiles(filePath, false);
      return { path: filePath };
    });
    else void runAction(async () => {
      if (!state.selectedSandboxId) return;
      const response = await b0x().readFile(state.selectedSandboxId, filePath);
      state.fileContent = response.content;
      return response;
    });
  }
  if (downloadArtifact) void runAction(async () => {
    const artifact = state.artifacts.find((item) => item.id === downloadArtifact);
    const bytes = await b0x().downloadArtifact(downloadArtifact);
    const url = URL.createObjectURL(new Blob([bytes], { type: artifact?.contentType ?? "application/octet-stream" }));
    window.open(url, "_blank", "noopener,noreferrer");
    return { opened: downloadArtifact };
  });
  if (shareArtifact) void runAction(async () => b0x().shareArtifact(shareArtifact));
  if (deleteArtifact) void runAction(async () => {
    const result = await b0x().deleteArtifact(deleteArtifact);
    await refresh();
    return result;
  });
  if (diffCheckpoint) void runAction(async () => b0x().diffCheckpoint(diffCheckpoint, state.selectedSandboxId || undefined));
  if (restoreCheckpoint) void runAction(async () => {
    const result = await b0x().restoreCheckpoint(restoreCheckpoint);
    await refresh();
    return result;
  });
  if (closeBrowser) void runAction(async () => {
    const result = await b0x().closeBrowserSession(closeBrowser);
    await refresh();
    return result;
  });
});

appRoot.addEventListener("click", (event) => {
  const id = (event.target as HTMLElement).id;
  if (id === "save") {
    state.baseUrl = (document.querySelector<HTMLInputElement>("#baseUrl")?.value || defaultBaseUrl()).replace(/\/+$/g, "");
    state.apiKey = document.querySelector<HTMLInputElement>("#apiKey")?.value || "";
    localStorage.setItem("b0x.baseUrl", state.baseUrl);
    localStorage.setItem("b0x.apiKey", state.apiKey);
    void refresh();
  }
  if (id === "refresh") void refresh();
  if (id === "createSandbox") void runAction(async () => {
    const name = document.querySelector<HTMLInputElement>("#sandboxName")?.value || undefined;
    const templateId = document.querySelector<HTMLSelectElement>("#sandboxTemplate")?.value as SandboxTemplate["id"] | undefined;
    const sandbox = await b0x().createSandbox({ name, templateId, wake: true });
    state.selectedSandboxId = sandbox.id;
    await refresh();
    return sandbox;
  });
  if (id === "wakeSandbox" && state.selectedSandboxId) void runAction(async () => {
    const result = await b0x().wakeSandbox(state.selectedSandboxId);
    await refresh();
    return result;
  });
  if (id === "destroySandbox" && state.selectedSandboxId) void runAction(async () => {
    const result = await b0x().destroySandbox(state.selectedSandboxId);
    await refresh();
    return result;
  });
  if (id === "runExec" && state.selectedSandboxId) void runAction(async () => {
    const command = document.querySelector<HTMLInputElement>("#execCommand")?.value || "";
    const stream = document.querySelector<HTMLInputElement>("#execStream")?.checked ?? false;
    if (stream) {
      await streamExec(command);
      await refresh();
      return "stream complete";
    }
    const result = await b0x().exec(state.selectedSandboxId, { command });
    await refresh();
    return result;
  });
  if (id === "loadFiles") void runAction(async () => {
    const path = document.querySelector<HTMLInputElement>("#filePath")?.value || "/workspace";
    await loadFiles(path, false);
    return { path };
  });
  if (id === "readFile" && state.selectedSandboxId) void runAction(async () => {
    const path = document.querySelector<HTMLInputElement>("#filePath")?.value || "/workspace";
    const response = await b0x().readFile(state.selectedSandboxId, path);
    state.fileContent = response.content;
    return response;
  });
  if (id === "writeFile" && state.selectedSandboxId) void runAction(async () => {
    const path = document.querySelector<HTMLInputElement>("#filePath")?.value || "/workspace/file.txt";
    const content = document.querySelector<HTMLTextAreaElement>("#fileContent")?.value || "";
    const response = await b0x().writeFile(state.selectedSandboxId, { path, content });
    await loadFiles(dirnameLike(path), false);
    return response;
  });
  if (id === "inspectBrowser") void runAction(async () => {
    const url = document.querySelector<HTMLInputElement>("#browserUrl")?.value || "https://example.com";
    const result = await b0x().inspectBrowser({ url, screenshot: true, includeLinks: true });
    await refresh();
    return result;
  });
  if (id === "evalBrowser") void runAction(async () => {
    const latest = state.browsers.find((browser) => browser.status === "open") ?? state.browsers[0];
    if (!latest) throw new Error("No browser session available");
    const expression = document.querySelector<HTMLInputElement>("#browserExpression")?.value || "document.title";
    return b0x().evaluate(latest.id, { expression });
  });
  if (id === "streamBrowser") void runAction(async () => {
    await streamBrowserLive();
    return { status: state.browserStreamStatus, frames: state.browserStreamFrames };
  });
  if (id === "stopBrowserStream") {
    state.browserStreamStatus = "stopping";
    browserStreamAbort?.abort();
    updateBrowserStreamDom();
  }
  if (id === "createCheckpoint" && state.selectedSandboxId) void runAction(async () => {
    const name = document.querySelector<HTMLInputElement>("#checkpointName")?.value || undefined;
    const result = await b0x().createCheckpoint(state.selectedSandboxId, { name });
    await refresh();
    return result;
  });
});

function dirnameLike(path: string): string {
  const clean = path.replace(/\/+$/g, "");
  const index = clean.lastIndexOf("/");
  return index <= 0 ? "/" : clean.slice(0, index);
}

render();
void refresh();
