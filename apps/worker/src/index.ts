import { proxyToSandbox, Sandbox } from "@cloudflare/sandbox";
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { createApp } from "./routes";
import type { Env } from "./env";
import { jsonError } from "./http";
import { type JobMessage, processJobMessage } from "./jobs";

export { Sandbox };

const app = createApp();

export class B0xWorkflow extends WorkflowEntrypoint<Env, JobMessage> {
  async run(event: WorkflowEvent<JobMessage>, step: WorkflowStep): Promise<void> {
    await step.do("process b0x job", async () => {
      await processJobMessage(this.env, event.payload);
    });
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      const proxy = await proxyToSandbox(request, env as never);
      if (proxy) return proxy;
      return app.fetch(request, env, ctx);
    } catch (error) {
      return jsonError(error);
    }
  },

  async queue(batch: MessageBatch<JobMessage>, env: Env, ctx: ExecutionContext): Promise<void> {
    for (const message of batch.messages) {
      ctx.waitUntil(
        processJobMessage(env, message.body)
          .then(() => message.ack())
          .catch((error) => {
            console.error("b0x queue job failed", error);
            message.retry();
          }),
      );
    }
  },
};

