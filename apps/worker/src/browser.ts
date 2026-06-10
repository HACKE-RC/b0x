import { acquire, connect, launch } from "@cloudflare/playwright";
import {
  type ArtifactRecord,
  type BrowserExtractRequest,
  type BrowserExtractResult,
  type BrowserEvaluateRequest,
  type BrowserEvaluateResult,
  type BrowserInspectRequest,
  type BrowserInspectResult,
  type BrowserGotoRequest,
  type BrowserPdfRequest,
  type BrowserScreenshotRequest,
  type BrowserSessionRecord,
  type BrowserStreamEvent,
  type BrowserStreamRequest,
  type CreateBrowserSessionRequest,
  type JsonObject,
} from "@b0x/shared";
import { putArtifact } from "./artifacts";
import { Repository } from "./db";
import type { Env } from "./env";
import { HttpError } from "./http";
import { nowIso, randomId } from "./ids";

type BrowserLike = {
  contexts(): BrowserContextLike[];
  newPage(): Promise<PageLike>;
  close(): Promise<void>;
  sessionId(): string;
};

type BrowserContextLike = {
  pages(): PageLike[];
  newPage(): Promise<PageLike>;
  newCDPSession(page: PageLike): Promise<CdpSessionLike>;
};

type PageLike = {
  goto(url: string, options?: Record<string, unknown>): Promise<unknown>;
  title(): Promise<string>;
  url(): string;
  context(): BrowserContextLike;
  screenshot(options?: Record<string, unknown>): Promise<Uint8Array>;
  pdf(options?: Record<string, unknown>): Promise<Uint8Array>;
  textContent(selector: string): Promise<string | null>;
  evaluate<T>(fn: () => T): Promise<T>;
  evaluate<T, A>(fn: (arg: A) => T, arg: A): Promise<T>;
};

type CdpSessionLike = {
  on(event: string, listener: (payload: CdpScreencastFramePayload) => void): CdpSessionLike;
  off(event: string, listener: (payload: CdpScreencastFramePayload) => void): CdpSessionLike;
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  detach(): Promise<void>;
};

interface CdpScreencastFramePayload {
  data: string;
  metadata?: Record<string, unknown>;
  sessionId: number;
}

const encoder = new TextEncoder();

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function asJsonObject(value: unknown): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return JSON.parse(JSON.stringify(value)) as JsonObject;
}

function sse(event: BrowserStreamEvent): Uint8Array {
  return encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
}

async function firstPage(browser: BrowserLike): Promise<PageLike> {
  const context = browser.contexts()[0];
  if (context) {
    const page = context.pages()[0] ?? await context.newPage();
    return page;
  }
  return browser.newPage();
}

async function connectBrowser(env: Env, session: BrowserSessionRecord & { providerSessionId: string }): Promise<BrowserLike> {
  return await connect(env.BROWSER as never, session.providerSessionId) as BrowserLike;
}

async function restoredPage(env: Env, session: BrowserSessionRecord & { providerSessionId: string }): Promise<PageLike> {
  const browser = await connectBrowser(env, session);
  const page = await firstPage(browser);
  if (session.currentUrl && page.url() === "about:blank") {
    await page.goto(session.currentUrl, { waitUntil: "load" });
  }
  return page;
}

function assertAllowedBrowserUrl(env: Env, url: string): void {
  const parsed = new URL(url);
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new HttpError(400, "Browser URL must use http or https");
  }
  if (env.BLOCK_PRIVATE_BROWSER_URLS === "false") return;
  const host = parsed.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) {
    throw new HttpError(403, "Browser URL targets localhost");
  }
  const ipv4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (ipv4) {
    const [, aRaw, bRaw] = ipv4;
    const a = Number(aRaw);
    const b = Number(bRaw);
    if (a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) {
      throw new HttpError(403, "Browser URL targets a private IPv4 address");
    }
  }
  if (host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80")) {
    throw new HttpError(403, "Browser URL targets a private IPv6 address");
  }
}

export async function createBrowserSession(env: Env, input: CreateBrowserSessionRequest): Promise<BrowserSessionRecord> {
  const provider = await acquire(env.BROWSER as never, { keep_alive: 600000 }) as { sessionId: string };
  const now = nowIso();
  const record: BrowserSessionRecord & { providerSessionId: string } = {
    id: randomId("brw"),
    sandboxId: input.sandboxId,
    status: "open",
    metadata: input.metadata ?? {},
    createdAt: now,
    updatedAt: now,
    providerSessionId: provider.sessionId,
  };
  await new Repository(env).insertBrowserSession(record);
  return record;
}

export async function gotoBrowser(env: Env, id: string, input: BrowserGotoRequest): Promise<BrowserSessionRecord> {
  assertAllowedBrowserUrl(env, input.url);
  const repo = new Repository(env);
  const record = await repo.getBrowserSession(id);
  if (!record) throw new HttpError(404, "Browser session not found");
  const browser = await connectBrowser(env, record);
  const page = await firstPage(browser);
  await page.goto(input.url, { waitUntil: input.waitUntil ?? "load" });
  const updated = await repo.updateBrowserSession(id, { currentUrl: page.url(), status: "open" });
  return updated ?? record;
}

export async function screenshotBrowser(env: Env, id: string, input: BrowserScreenshotRequest): Promise<ArtifactRecord> {
  const repo = new Repository(env);
  const record = await repo.getBrowserSession(id);
  if (!record) throw new HttpError(404, "Browser session not found");
  const page = await restoredPage(env, record);
  const bytes = await page.screenshot({ fullPage: input.fullPage ?? true });
  return putArtifact(env, {
    sandboxId: record.sandboxId,
    kind: "screenshot",
    name: input.name ?? "screenshot.png",
    contentType: "image/png",
    bytes,
    metadata: { browserSessionId: id, url: page.url() },
  });
}

export async function pdfBrowser(env: Env, id: string, input: BrowserPdfRequest): Promise<ArtifactRecord> {
  const repo = new Repository(env);
  const record = await repo.getBrowserSession(id);
  if (!record) throw new HttpError(404, "Browser session not found");
  const page = await restoredPage(env, record);
  const bytes = await page.pdf({ format: input.format ?? "A4", printBackground: input.printBackground ?? true });
  return putArtifact(env, {
    sandboxId: record.sandboxId,
    kind: "pdf",
    name: input.name ?? "page.pdf",
    contentType: "application/pdf",
    bytes,
    metadata: { browserSessionId: id, url: page.url() },
  });
}

export async function extractBrowser(env: Env, id: string, input: BrowserExtractRequest): Promise<BrowserExtractResult> {
  const repo = new Repository(env);
  const record = await repo.getBrowserSession(id);
  if (!record) throw new HttpError(404, "Browser session not found");
  const page = await restoredPage(env, record);
  const max = input.maxTextChars ?? 5000;
  const text = input.selector
    ? (await page.textContent(input.selector))?.slice(0, max)
    : await page.evaluate(() => document.body?.innerText?.slice(0, 5000) ?? "");
  const links = input.includeLinks
    ? await page.evaluate(() => Array.from(document.querySelectorAll("a")).slice(0, 100).map((a) => ({
      href: (a as HTMLAnchorElement).href,
      text: (a.textContent ?? "").trim().slice(0, 160),
    })))
    : undefined;
  return {
    title: await page.title(),
    url: page.url(),
    text: text ?? "",
    links,
  };
}

export async function evaluateBrowser(env: Env, id: string, input: BrowserEvaluateRequest): Promise<BrowserEvaluateResult> {
  const repo = new Repository(env);
  const record = await repo.getBrowserSession(id);
  if (!record) throw new HttpError(404, "Browser session not found");
  const page = await restoredPage(env, record);
  const value = await page.evaluate((expression) => {
    const evaluated = (0, eval)(expression) as unknown;
    return JSON.parse(JSON.stringify(evaluated ?? null)) as never;
  }, input.expression);
  return { url: page.url(), value };
}

export async function streamBrowser(
  env: Env,
  id: string,
  input: BrowserStreamRequest,
  signal?: AbortSignal,
  ctx?: { waitUntil(promise: Promise<unknown>): void },
): Promise<Response> {
  if (input.url) assertAllowedBrowserUrl(env, input.url);
  const repo = new Repository(env);
  const record = await repo.getBrowserSession(id);
  if (!record) throw new HttpError(404, "Browser session not found");

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const durationMs = Math.min(Math.max(input.durationMs ?? 30000, 1000), 300000);
  const maxFrames = input.maxFrames ? Math.min(Math.max(input.maxFrames, 1), 2000) : undefined;
  const format = input.format ?? "jpeg";
  const contentType = format === "png" ? "image/png" : "image/jpeg";
  let writeChain = Promise.resolve();
  let stopped = false;
  let frameCount = 0;
  let stopReason = "complete";
  let resolveStop: () => void = () => undefined;
  const stopPromise = new Promise<void>((resolve) => {
    resolveStop = resolve;
  });

  function stop(reason: string): void {
    if (stopped) return;
    stopped = true;
    stopReason = reason;
    resolveStop();
  }

  function enqueue(event: BrowserStreamEvent): Promise<void> {
    writeChain = writeChain.then(async () => {
      if (stopReason === "aborted") return;
      await writer.write(sse(event));
    });
    return writeChain;
  }

  const pump = (async () => {
    let cdp: CdpSessionLike | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abortListener = () => stop("aborted");
    try {
      const page = await restoredPage(env, record);
      if (input.url) {
        await page.goto(input.url, { waitUntil: input.waitUntil ?? "load" });
        const updated = await repo.updateBrowserSession(id, { currentUrl: page.url(), status: "open" });
        await enqueue({
          type: "navigated",
          timestamp: nowIso(),
          sessionId: id,
          url: updated?.currentUrl ?? page.url(),
        });
      }

      cdp = await page.context().newCDPSession(page);
      const onFrame = (payload: CdpScreencastFramePayload) => {
        if (stopped) return;
        frameCount += 1;
        const frameId = frameCount;
        void enqueue({
          type: "frame",
          timestamp: nowIso(),
          sessionId: id,
          frameId,
          contentType,
          data: payload.data,
          metadata: asJsonObject(payload.metadata),
        }).then(async () => {
          await cdp?.send("Page.screencastFrameAck", { sessionId: payload.sessionId });
          if (maxFrames && frameId >= maxFrames) stop("max_frames");
        }).catch(() => stop("write_failed"));
      };

      cdp.on("Page.screencastFrame", onFrame);
      signal?.addEventListener("abort", abortListener, { once: true });
      timer = setTimeout(() => stop("duration"), durationMs);

      await cdp.send("Page.enable");
      await enqueue({
        type: "start",
        timestamp: nowIso(),
        sessionId: id,
        url: page.url(),
        format,
        maxFrames,
        durationMs,
      });
      const params: Record<string, unknown> = {
        format,
        maxWidth: input.maxWidth ?? 1280,
        maxHeight: input.maxHeight ?? 720,
        everyNthFrame: input.everyNthFrame ?? 1,
      };
      if (format === "jpeg") params.quality = input.quality ?? 70;
      await cdp.send("Page.startScreencast", params);

      await stopPromise;
      cdp.off("Page.screencastFrame", onFrame);
      await cdp.send("Page.stopScreencast").catch(() => undefined);
      await repo.updateBrowserSession(id, { currentUrl: page.url(), status: "open" });
      await writeChain;
      if (stopReason !== "aborted") {
        await enqueue({
          type: "complete",
          timestamp: nowIso(),
          sessionId: id,
          url: page.url(),
          frames: frameCount,
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (stopReason !== "aborted") {
        await enqueue({
          type: "error",
          timestamp: nowIso(),
          sessionId: id,
          error: message,
        }).catch(() => undefined);
      }
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", abortListener);
      if (cdp) await cdp.detach().catch(() => undefined);
      await writeChain.catch(() => undefined);
      await writer.close().catch(() => undefined);
    }
  })();

  if (ctx) ctx.waitUntil(pump.catch(() => undefined));
  else void pump.catch(() => undefined);

  return new Response(readable, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      "connection": "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}

export async function inspectBrowser(env: Env, input: BrowserInspectRequest): Promise<BrowserInspectResult> {
  assertAllowedBrowserUrl(env, input.url);
  const session = await createBrowserSession(env, { metadata: { inspect: true, url: input.url } });
  const updated = await gotoBrowser(env, session.id, { url: input.url });
  const extract = await extractBrowser(env, session.id, {
    selector: input.selector,
    includeLinks: input.includeLinks ?? true,
  });
  const screenshotArtifact = input.screenshot === false
    ? undefined
    : await screenshotBrowser(env, session.id, { name: "inspect-screenshot.png", fullPage: true });
  const pdfArtifact = input.pdf ? await pdfBrowser(env, session.id, { name: "inspect.pdf" }) : undefined;
  const closed = await closeBrowserSession(env, session.id);
  return {
    session: { ...closed, currentUrl: updated.currentUrl },
    extract,
    screenshotArtifact,
    pdfArtifact,
  };
}

export async function closeBrowserSession(env: Env, id: string): Promise<BrowserSessionRecord> {
  const repo = new Repository(env);
  const record = await repo.getBrowserSession(id);
  if (!record) throw new HttpError(404, "Browser session not found");
  if (record.status === "open") {
    try {
      const browser = await connectBrowser(env, record);
      await browser.close();
    } catch {
      // The provider may already have reaped the session; the b0x record should still close.
    }
  }
  const updated = await repo.updateBrowserSession(id, { status: "closed", closedAt: nowIso() });
  return updated ?? record;
}

export async function oneShotBrowserRun(env: Env, input: { action: string; url?: string; sandboxId?: string }): Promise<Response> {
  const browser = await launch(env.BROWSER as never) as BrowserLike;
  try {
    const page = await firstPage(browser);
    if (input.url) {
      assertAllowedBrowserUrl(env, input.url);
      await page.goto(input.url, { waitUntil: "load" });
    }
    if (input.action === "goto") {
      return Response.json({ title: await page.title(), url: page.url() });
    }
    if (input.action === "extract") {
      const result: BrowserExtractResult = {
        title: await page.title(),
        url: page.url(),
        text: await page.evaluate((() => document.body?.innerText?.slice(0, 5000) ?? "") as never),
      };
      return Response.json(result);
    }
    if (input.action === "screenshot") {
      const bytes = await page.screenshot({ fullPage: true });
      return Response.json({
        contentType: "image/png",
        contentBase64: bytesToBase64(new Uint8Array(bytes)),
      });
    }
    if (input.action === "pdf") {
      const bytes = await page.pdf({ format: "A4", printBackground: true });
      return Response.json({
        contentType: "application/pdf",
        contentBase64: bytesToBase64(new Uint8Array(bytes)),
      });
    }
    throw new HttpError(400, "Unsupported browser action");
  } finally {
    await browser.close();
  }
}
