import { type ArtifactKind, type ArtifactRecord, safeName, type JsonObject } from "@b0x/shared";
import type { Env } from "./env";
import { Repository } from "./db";
import { HttpError } from "./http";
import { nowIso, randomId, randomToken, sha256Base64Url } from "./ids";

export function artifactKey(input: { sandboxId?: string; artifactId: string; name: string; kind: ArtifactKind }): string {
  const owner = input.sandboxId ? `sandboxes/${input.sandboxId}` : "global";
  return `${owner}/artifacts/${input.kind}/${input.artifactId}/${safeName(input.name)}`;
}

export async function putArtifact(
  env: Env,
  input: {
    sandboxId?: string;
    jobId?: string;
    kind: ArtifactKind;
    name: string;
    contentType?: string;
    bytes: ArrayBuffer | Uint8Array | string;
    metadata?: JsonObject;
    expiresAt?: string;
  },
): Promise<ArtifactRecord> {
  const id = randomId("art");
  const key = artifactKey({ sandboxId: input.sandboxId, artifactId: id, name: input.name, kind: input.kind });
  const body = typeof input.bytes === "string" ? input.bytes : input.bytes;
  const size = typeof input.bytes === "string" ? new TextEncoder().encode(input.bytes).byteLength : input.bytes.byteLength;
  const maxBytes = Number(env.MAX_ARTIFACT_BYTES ?? "52428800");
  if (size > maxBytes) {
    throw new HttpError(413, `Artifact exceeds MAX_ARTIFACT_BYTES (${maxBytes})`);
  }
  await env.B0X_ARTIFACTS.put(key, body, {
    httpMetadata: { contentType: input.contentType ?? "application/octet-stream" },
    customMetadata: { artifactId: id, kind: input.kind },
  });
  const record: ArtifactRecord = {
    id,
    sandboxId: input.sandboxId,
    jobId: input.jobId,
    kind: input.kind,
    name: input.name,
    key,
    contentType: input.contentType ?? "application/octet-stream",
    size,
    metadata: input.metadata ?? {},
    createdAt: nowIso(),
    expiresAt: input.expiresAt,
  };
  await new Repository(env).insertArtifact(record);
  return record;
}

export async function downloadArtifact(env: Env, id: string): Promise<Response> {
  const record = await new Repository(env).getArtifact(id);
  if (!record) throw new HttpError(404, "Artifact not found");
  const object = await env.B0X_ARTIFACTS.get(record.key);
  if (!object) throw new HttpError(404, "Artifact bytes not found in R2");
  return new Response(object.body, {
    headers: {
      "content-type": object.httpMetadata?.contentType ?? record.contentType,
      "content-disposition": `attachment; filename="${safeName(record.name)}"`,
    },
  });
}

export async function shareArtifact(env: Env, id: string, origin: string, expiresAt?: string): Promise<{ artifactId: string; shareUrl: string; expiresAt?: string }> {
  const repo = new Repository(env);
  const record = await repo.getArtifact(id);
  if (!record) throw new HttpError(404, "Artifact not found");
  const token = randomToken("shr", 32);
  await repo.setArtifactShareHash(id, await sha256Base64Url(token), expiresAt);
  return {
    artifactId: id,
    shareUrl: `${origin.replace(/\/+$/g, "")}/share/${token}`,
    expiresAt,
  };
}

export async function downloadSharedArtifact(env: Env, token: string): Promise<Response> {
  const hash = await sha256Base64Url(token);
  const record = await new Repository(env).getArtifactByShareHash(hash);
  if (!record) throw new HttpError(404, "Shared artifact not found");
  if (record.expiresAt && Date.parse(record.expiresAt) < Date.now()) {
    throw new HttpError(410, "Shared artifact link expired");
  }
  const object = await env.B0X_ARTIFACTS.get(record.key);
  if (!object) throw new HttpError(404, "Artifact bytes not found in R2");
  return new Response(object.body, {
    headers: {
      "content-type": object.httpMetadata?.contentType ?? record.contentType,
      "content-disposition": `inline; filename="${safeName(record.name)}"`,
    },
  });
}
