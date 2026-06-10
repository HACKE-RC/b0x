import { type ApiErrorResponse } from "@b0x/shared";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export function jsonError(error: unknown, requestId?: string): Response {
  if (error instanceof HttpError) {
    const body: ApiErrorResponse = {
      error: error.status >= 500 ? "server_error" : "request_error",
      message: error.message,
      details: error.details as ApiErrorResponse["details"],
      requestId,
    };
    return Response.json(body, { status: error.status });
  }
  const message = error instanceof Error ? error.message : "Unexpected error";
  return Response.json({ error: "server_error", message, requestId } satisfies ApiErrorResponse, { status: 500 });
}

export async function readJson<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new HttpError(400, "Expected a JSON request body");
  }
}

export function ok<T>(body: T, status = 200): Response {
  return Response.json(body, { status });
}

