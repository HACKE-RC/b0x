import type { Sandbox } from "@cloudflare/sandbox";
import type { JobMessage } from "./jobs";

export interface Env {
  Sandbox: DurableObjectNamespace<Sandbox>;
  B0X_DB: D1Database;
  B0X_ARTIFACTS: R2Bucket;
  BACKUP_BUCKET: R2Bucket;
  B0X_JOBS: Queue<JobMessage>;
  B0X_WORKFLOW?: Workflow<JobMessage>;
  BROWSER: Fetcher;
  ASSETS?: Fetcher;
  B0X_API_KEY_PEPPER?: string;
  B0X_ADMIN_TOKEN?: string;
  B0X_PUBLIC_BASE_URL?: string;
  DEFAULT_SANDBOX_SLEEP_AFTER?: string;
  CHECKPOINT_TTL_SECONDS?: string;
  MAX_ACTIVE_SANDBOXES?: string;
  MAX_COMMAND_TIMEOUT_MS?: string;
  MAX_ARTIFACT_BYTES?: string;
  EVENT_RETENTION_DAYS?: string;
  BLOCK_PRIVATE_BROWSER_URLS?: string;
  PREVIEW_HOSTNAME?: string;
  B0X_DEV_MODE?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  CF_ACCOUNT_ID?: string;
  B0X_R2_BUCKET_NAME?: string;
}

export function isDevMode(env: Env): boolean {
  return env.B0X_DEV_MODE === "true";
}
