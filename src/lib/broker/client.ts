import {
  clearSessionCookie,
  sessionConfigurationError,
  sessionResponseHeaders,
  sessionToken,
} from "./session.ts";
import { kiteAdapter } from "../kite/adapter.ts";
import { KiteError } from "../kite/http.ts";

export class BrokerHttpError extends Error {
  readonly status: number;
  readonly details: {
    code?: string;
    message?: string;
    resource?: string;
    type?: "http" | "invalid-json" | "upstream-failure";
    retryAfterSeconds?: number;
  };

  constructor(status: number, message: string, details: BrokerHttpError["details"] = {}) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export function requireBrokerSession(request: Request): string | Response {
  try {
    const token = sessionToken(request);
    if (token) return token;
    return brokerErrorResponse(new BrokerHttpError(401, ""), "");
  } catch {
    return sessionConfigurationError();
  }
}

export async function brokerJson(url: URL, token: string, resource: string, signal: AbortSignal): Promise<unknown> {
  try {
    return await kiteAdapter.read(url, token, signal);
  } catch (error) {
    if (error instanceof KiteError) throw new BrokerHttpError(error.status,
      `Kite could not load ${resource}. ${error.message}`, { resource, type: "http", code: error.errorType, message: error.message,
        ...(error.status === 429 ? { retryAfterSeconds: error.retryAfterSeconds ?? 60 } : {}) });
    throw error;
  }
}

export function brokerErrorResponse(error: unknown, message: string) {
  if (error instanceof KiteError) return brokerErrorResponse(new BrokerHttpError(error.status, error.message, {
    type: "http", code: error.errorType, message: error.message, retryAfterSeconds: error.retryAfterSeconds,
  }), message);
  const status = error instanceof BrokerHttpError ? error.status : 502;
  const unauthorized = status === 401;
  const timeout = error instanceof DOMException && error.name === "TimeoutError";
  if (status >= 500) console.error(message);
  return Response.json(
    { error: unauthorized
      ? "Your Kite session has expired or is missing. Connect to Kite again."
      : error instanceof BrokerHttpError ? error.message
      : timeout ? "The Kite request timed out. Please retry." : message,
      failureType: error instanceof BrokerHttpError ? error.details.type ?? "http" : timeout ? "timeout" : "request-failed",
      ...(error instanceof BrokerHttpError && error.details.resource ? { stage: error.details.resource } : {}),
      ...(error instanceof BrokerHttpError && error.details.code ? { upstreamCode: error.details.code } : {}),
      ...(error instanceof BrokerHttpError && error.details.message ? { upstreamMessage: error.details.message } : {}),
      ...(error instanceof BrokerHttpError && error.details.retryAfterSeconds !== undefined ? { retryAfterSeconds: error.details.retryAfterSeconds } : {}),
    },
    { status, headers: unauthorized
      ? { ...sessionResponseHeaders, "Set-Cookie": clearSessionCookie() }
      : { ...sessionResponseHeaders, ...(error instanceof BrokerHttpError && error.details.retryAfterSeconds !== undefined
        ? { "Retry-After": String(error.details.retryAfterSeconds) } : {}) } },
  );
}
