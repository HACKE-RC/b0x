import { type ExecRequest, type JobType, type JsonObject } from "@b0x/shared";
import type { Env } from "./env";
import { Repository } from "./db";
import { getSandboxOrThrow, runExec } from "./sandboxes";

export interface JobMessage {
  jobId: string;
  type: JobType;
  sandboxId?: string;
  input: JsonObject;
  requestUrl: string;
}

export async function enqueueJob(env: Env, message: Omit<JobMessage, "jobId">): Promise<string> {
  const repo = new Repository(env);
  const job = await repo.insertJob({
    sandboxId: message.sandboxId,
    type: message.type,
    status: "queued",
    input: message.input,
  });
  const full: JobMessage = { ...message, jobId: job.id };
  if (env.B0X_WORKFLOW) {
    await env.B0X_WORKFLOW.create({ id: job.id, params: full });
  } else {
    await env.B0X_JOBS.send(full);
  }
  return job.id;
}

export async function processJobMessage(env: Env, message: JobMessage): Promise<void> {
  const repo = new Repository(env);
  await repo.updateJob(message.jobId, "running");
  try {
    if (message.type === "exec") {
      if (!message.sandboxId) throw new Error("exec jobs require sandboxId");
      const sandbox = await getSandboxOrThrow(env, message.sandboxId);
      const result = await runExec(env, sandbox, message.input as unknown as ExecRequest, message.requestUrl, message.jobId);
      await repo.updateJob(message.jobId, result.success ? "succeeded" : "failed", result as unknown as JsonObject);
      return;
    }
    throw new Error(`unsupported queued job type: ${message.type}`);
  } catch (error) {
    await repo.updateJob(message.jobId, "failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}
