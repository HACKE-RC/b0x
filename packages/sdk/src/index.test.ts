import { describe, expect, it } from "vitest";
import { B0xClient } from "./index";

describe("B0xClient", () => {
  it("sends API keys and typed JSON bodies", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const client = new B0xClient({
      baseUrl: "https://box.example",
      apiKey: "b0x_test",
      fetchImpl: (async (url: URL | RequestInfo, init?: RequestInit) => {
        calls.push({ url: String(url), init: init ?? {} });
        return new Response(JSON.stringify({ id: "sbx_1", status: "created", workspaceDir: "/workspace", metadata: {}, createdAt: "now", updatedAt: "now" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });

    await client.createSandbox({ name: "demo" });
    expect(calls[0]?.url).toBe("https://box.example/api/sandboxes");
    expect((calls[0]?.init.headers as Record<string, string>).Authorization).toBe("Bearer b0x_test");
    expect(calls[0]?.init.body).toBe(JSON.stringify({ name: "demo" }));
  });

  it("builds requests for streaming, checkpoint diff, browser inspect, and cleanup", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const client = new B0xClient({
      baseUrl: "https://box.example/",
      apiKey: "b0x_test",
      adminToken: "admin",
      fetchImpl: (async (url: URL | RequestInfo, init?: RequestInit) => {
        calls.push({ url: String(url), init: init ?? {} });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch,
    });

    await client.execStream("sbx_1", { command: "echo hi" });
    await client.diffCheckpoint("chk_1", "sbx_1");
    await client.inspectBrowser({ url: "https://example.com", screenshot: true });
    await client.streamBrowser("brw_1", { maxFrames: 2 });
    await client.cleanup();

    expect(calls.map((call) => call.url)).toEqual([
      "https://box.example/api/sandboxes/sbx_1/exec/stream",
      "https://box.example/api/checkpoints/chk_1/diff?sandboxId=sbx_1",
      "https://box.example/api/browser/inspect",
      "https://box.example/api/browser/sessions/brw_1/stream",
      "https://box.example/api/maintenance/cleanup",
    ]);
    expect((calls[4]?.init.headers as Record<string, string>)["x-b0x-admin-token"]).toBe("admin");
  });

  it("reports non-json API responses without reading the body twice", async () => {
    const client = new B0xClient({
      baseUrl: "https://box.example/",
      apiKey: "b0x_test",
      fetchImpl: (async () => new Response("<!doctype html><title>Vite</title>", {
        status: 200,
        headers: { "content-type": "text/html" },
      })) as typeof fetch,
    });

    await expect(client.health()).rejects.toMatchObject({
      name: "B0xError",
      status: 200,
      message: expect.stringContaining("Expected JSON from b0x API"),
    });
  });
});
