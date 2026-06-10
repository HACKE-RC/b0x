#!/usr/bin/env node
import { stdin, stdout } from "node:process";
import { B0xClient } from "@b0x/sdk";

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number;
  method: string;
  params?: Record<string, unknown>;
}

interface ToolCall {
  name: string;
  arguments?: Record<string, unknown>;
}

const tools = [
  {
    name: "b0x_health",
    description: "Check the configured b0x backend health.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "b0x_create_sandbox",
    description: "Create a b0x sandbox, optionally with a template.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        templateId: { type: "string" },
        wake: { type: "boolean" },
      },
    },
  },
  {
    name: "b0x_exec",
    description: "Run a command in a b0x sandbox.",
    inputSchema: {
      type: "object",
      required: ["sandboxId", "command"],
      properties: {
        sandboxId: { type: "string" },
        command: { type: "string" },
        cwd: { type: "string" },
      },
    },
  },
  {
    name: "b0x_read_file",
    description: "Read a file from a b0x sandbox.",
    inputSchema: {
      type: "object",
      required: ["sandboxId", "path"],
      properties: {
        sandboxId: { type: "string" },
        path: { type: "string" },
      },
    },
  },
  {
    name: "b0x_write_file",
    description: "Write a UTF-8 file into a b0x sandbox.",
    inputSchema: {
      type: "object",
      required: ["sandboxId", "path", "content"],
      properties: {
        sandboxId: { type: "string" },
        path: { type: "string" },
        content: { type: "string" },
      },
    },
  },
  {
    name: "b0x_browser_inspect",
    description: "Inspect a URL through Cloudflare Browser Rendering and optionally capture a screenshot.",
    inputSchema: {
      type: "object",
      required: ["url"],
      properties: {
        url: { type: "string" },
        screenshot: { type: "boolean" },
        pdf: { type: "boolean" },
      },
    },
  },
  {
    name: "b0x_browser_stream_sample",
    description: "Sample a Cloudflare Browser Rendering CDP stream and return frame/event summaries.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" },
        url: { type: "string" },
        maxFrames: { type: "number" },
        includeFrameData: { type: "boolean" },
      },
    },
  },
  {
    name: "b0x_checkpoint_create",
    description: "Create an R2-backed checkpoint for a sandbox.",
    inputSchema: {
      type: "object",
      required: ["sandboxId"],
      properties: {
        sandboxId: { type: "string" },
        name: { type: "string" },
      },
    },
  },
  {
    name: "b0x_checkpoint_diff",
    description: "Diff the current sandbox filesystem against a checkpoint snapshot.",
    inputSchema: {
      type: "object",
      required: ["checkpointId"],
      properties: {
        checkpointId: { type: "string" },
        sandboxId: { type: "string" },
      },
    },
  },
] as const;

function client(): B0xClient {
  const baseUrl = process.env.B0X_URL;
  const apiKey = process.env.B0X_API_KEY;
  if (!baseUrl || !apiKey) {
    throw new Error("B0X_URL and B0X_API_KEY are required");
  }
  return new B0xClient({ baseUrl, apiKey });
}

function asString(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${name} is required`);
  return value;
}

function send(message: unknown): void {
  const body = JSON.stringify(message);
  stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
}

function result(id: JsonRpcRequest["id"], value: unknown): void {
  send({ jsonrpc: "2.0", id, result: value });
}

function error(id: JsonRpcRequest["id"], err: unknown): void {
  send({
    jsonrpc: "2.0",
    id,
    error: {
      code: -32000,
      message: err instanceof Error ? err.message : String(err),
    },
  });
}

function textContent(value: unknown): { content: Array<{ type: "text"; text: string }> } {
  return { content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] };
}

async function browserStreamSample(api: B0xClient, args: Record<string, unknown>): Promise<unknown> {
  const created = typeof args.sessionId === "string" ? undefined : await api.createBrowserSession({ metadata: { source: "mcp-stream-sample" } });
  const sessionId = typeof args.sessionId === "string" ? args.sessionId : created?.id;
  if (!sessionId) throw new Error("sessionId is required");
  const maxFrames = typeof args.maxFrames === "number" ? args.maxFrames : 3;
  const response = await api.streamBrowser(sessionId, {
    url: typeof args.url === "string" ? args.url : undefined,
    maxFrames,
    durationMs: 15000,
    maxWidth: 960,
    maxHeight: 540,
  });
  const reader = response.body?.getReader();
  if (!reader) throw new Error("No stream body");
  const decoder = new TextDecoder();
  const events: unknown[] = [];
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice("data:".length).trim();
      if (!data) continue;
      const event = JSON.parse(data) as { type?: string; data?: string; [key: string]: unknown };
      if (event.type === "frame" && args.includeFrameData !== true) {
        const { data: _data, ...summary } = event;
        events.push({ ...summary, bytesBase64: _data?.length ?? 0 });
      } else {
        events.push(event);
      }
    }
  }
  return { sessionId, createdSessionId: created?.id, events };
}

async function callTool(input: ToolCall): Promise<unknown> {
  const args = input.arguments ?? {};
  const api = client();
  if (input.name === "b0x_health") return textContent(await api.health());
  if (input.name === "b0x_create_sandbox") {
    return textContent(await api.createSandbox({
      name: typeof args.name === "string" ? args.name : undefined,
      templateId: typeof args.templateId === "string" ? args.templateId as never : undefined,
      wake: args.wake === true,
    }));
  }
  if (input.name === "b0x_exec") {
    return textContent(await api.exec(asString(args.sandboxId, "sandboxId"), {
      command: asString(args.command, "command"),
      cwd: typeof args.cwd === "string" ? args.cwd : undefined,
    }));
  }
  if (input.name === "b0x_read_file") {
    return textContent(await api.readFile(asString(args.sandboxId, "sandboxId"), asString(args.path, "path")));
  }
  if (input.name === "b0x_write_file") {
    return textContent(await api.writeFile(asString(args.sandboxId, "sandboxId"), {
      path: asString(args.path, "path"),
      content: asString(args.content, "content"),
    }));
  }
  if (input.name === "b0x_browser_inspect") {
    return textContent(await api.inspectBrowser({
      url: asString(args.url, "url"),
      screenshot: args.screenshot !== false,
      pdf: args.pdf === true,
      includeLinks: true,
    }));
  }
  if (input.name === "b0x_browser_stream_sample") {
    return textContent(await browserStreamSample(api, args));
  }
  if (input.name === "b0x_checkpoint_create") {
    return textContent(await api.createCheckpoint(asString(args.sandboxId, "sandboxId"), {
      name: typeof args.name === "string" ? args.name : undefined,
    }));
  }
  if (input.name === "b0x_checkpoint_diff") {
    return textContent(await api.diffCheckpoint(
      asString(args.checkpointId, "checkpointId"),
      typeof args.sandboxId === "string" ? args.sandboxId : undefined,
    ));
  }
  throw new Error(`Unknown tool: ${input.name}`);
}

async function handle(request: JsonRpcRequest): Promise<void> {
  if (request.method.startsWith("notifications/")) return;
  if (request.method === "initialize") {
    result(request.id, {
      protocolVersion: "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "b0x-mcp", version: "0.1.0" },
    });
    return;
  }
  if (request.method === "tools/list") {
    result(request.id, { tools });
    return;
  }
  if (request.method === "tools/call") {
    result(request.id, await callTool(request.params as unknown as ToolCall));
    return;
  }
  result(request.id, {});
}

let buffer = Buffer.alloc(0);
stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd === -1) return;
    const header = buffer.subarray(0, headerEnd).toString("utf8");
    const lengthLine = header.split(/\r\n/).find((line) => line.toLowerCase().startsWith("content-length:"));
    const length = Number(lengthLine?.split(":")[1]?.trim());
    if (!Number.isFinite(length)) {
      buffer = Buffer.alloc(0);
      return;
    }
    const bodyStart = headerEnd + 4;
    const bodyEnd = bodyStart + length;
    if (buffer.length < bodyEnd) return;
    const body = buffer.subarray(bodyStart, bodyEnd).toString("utf8");
    buffer = buffer.subarray(bodyEnd);
    const request = JSON.parse(body) as JsonRpcRequest;
    void handle(request).catch((err) => error(request.id, err));
  }
});

stdin.resume();
