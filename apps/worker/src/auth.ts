import type { Context } from "hono";
import { type ApiKeyRecord } from "@b0x/shared";
import type { Env } from "./env";
import { isDevMode } from "./env";
import { HttpError } from "./http";
import { randomId, randomToken, sha256Base64Url } from "./ids";
import { Repository } from "./db";

export interface Principal {
  kind: "api-key" | "admin" | "sandbox-token";
  id: string;
  sandboxId?: string;
  scopes: string[];
}

function authHeader(c: Context<{ Bindings: Env }>): string | null {
  const header = c.req.header("authorization");
  if (header?.startsWith("Bearer ")) return header.slice("Bearer ".length).trim();
  return null;
}

function apiKeyPepper(env: Env): string {
  return env.B0X_API_KEY_PEPPER ?? "b0x-dev-pepper";
}

function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const left = enc.encode(a);
  const right = enc.encode(b);
  const max = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let index = 0; index < max; index += 1) {
    diff |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return diff === 0;
}

export async function hashApiKey(env: Env, key: string): Promise<string> {
  return sha256Base64Url(`${apiKeyPepper(env)}:${key}`);
}

export function parseApiKey(key: string): { id: string } | null {
  const match = /^b0x_(key_[0-9a-zA-Z]+)_sec_[0-9a-zA-Z]+$/.exec(key);
  return match?.[1] ? { id: match[1] } : null;
}

export async function createApiKey(env: Env, input: { name: string; scopes?: string[] }): Promise<{ key: string; record: ApiKeyRecord }> {
  const id = randomId("key");
  const secret = randomToken("sec", 32);
  const key = `b0x_${id}_${secret}`;
  const hash = await hashApiKey(env, key);
  const record = await new Repository(env).insertApiKey(id, input.name, hash, input.scopes ?? ["*"]);
  return { key, record };
}

export async function createSandboxToken(env: Env, sandboxId: string, scopes: string[], ttlSeconds: number): Promise<string> {
  const token = randomToken("sbt", 32);
  const hash = await hashApiKey(env, token);
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
  await new Repository(env).insertSandboxToken(sandboxId, hash, scopes, expiresAt);
  return token;
}

export async function requireAdmin(c: Context<{ Bindings: Env }>): Promise<Principal> {
  const configured = c.env.B0X_ADMIN_TOKEN;
  const provided = c.req.header("x-b0x-admin-token");
  if (configured && provided && constantTimeEqual(provided, configured)) {
    return { kind: "admin", id: "admin", scopes: ["*"] };
  }
  if (isDevMode(c.env) && !configured) {
    return { kind: "admin", id: "dev-admin", scopes: ["*"] };
  }
  throw new HttpError(401, "Admin token is required");
}

export async function requireApiKey(c: Context<{ Bindings: Env }>): Promise<Principal> {
  const key = authHeader(c);
  if (!key) {
    throw new HttpError(401, "Bearer API key is required");
  }

  if (key.startsWith("sbt_")) {
    return verifySandboxToken(c.env, key);
  }

  const parsed = parseApiKey(key);
  if (!parsed) {
    throw new HttpError(401, "Invalid API key format");
  }

  const repo = new Repository(c.env);
  const record = await repo.getApiKeyById(parsed.id);
  if (!record || record.revokedAt) {
    throw new HttpError(401, "API key not found or revoked");
  }
  const hash = await hashApiKey(c.env, key);
  if (!constantTimeEqual(hash, record.keyHash)) {
    throw new HttpError(401, "API key verification failed");
  }
  await repo.touchApiKey(parsed.id);
  return { kind: "api-key", id: parsed.id, scopes: record.scopes };
}

export async function requireApiKeyOrAdmin(c: Context<{ Bindings: Env }>): Promise<Principal> {
  try {
    return await requireApiKey(c);
  } catch (error) {
    if (error instanceof HttpError && error.status === 401) {
      return requireAdmin(c);
    }
    throw error;
  }
}

export async function verifySandboxToken(env: Env, token: string): Promise<Principal> {
  const hash = await hashApiKey(env, token);
  const record = await new Repository(env).getSandboxToken(hash);
  if (!record || record.revokedAt || Date.parse(record.expiresAt) < Date.now()) {
    throw new HttpError(401, "Sandbox token not found, expired, or revoked");
  }
  return { kind: "sandbox-token", id: "sandbox-token", sandboxId: record.sandboxId, scopes: record.scopes };
}

export function assertSandboxScope(principal: Principal, sandboxId: string): void {
  if (principal.kind === "sandbox-token" && principal.sandboxId !== sandboxId) {
    throw new HttpError(403, "Sandbox token cannot access this sandbox");
  }
}

export function requireScope(principal: Principal, scope: string): void {
  if (principal.scopes.includes("*") || principal.scopes.includes(scope)) return;
  const namespace = scope.split(":")[0];
  if (namespace && principal.scopes.includes(`${namespace}:*`)) return;
  throw new HttpError(403, `Missing required scope: ${scope}`);
}
