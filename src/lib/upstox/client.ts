import {
  clearSessionCookie,
  sessionConfigurationError,
  sessionResponseHeaders,
  sessionToken,
} from "./session.ts";

export class UpstoxHttpError extends Error {
  readonly status: number;
  readonly details: {
    code?: string;
    message?: string;
    resource?: string;
    type?: "http" | "invalid-json" | "upstream-failure";
    retryAfterSeconds?: number;
  };

  constructor(status: number, message: string, details: UpstoxHttpError["details"] = {}) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

function extractFailureDetails(body: unknown, token: string) {
  if (!body || typeof body !== "object") return {};
  const error = "errors" in body && Array.isArray(body.errors) ? body.errors[0] : "error" in body ? body.error : undefined;
  const rawMessage = typeof error === "string" ? error
    : error && typeof error === "object" && "message" in error ? error.message : undefined;
  const rawCode = error && typeof error === "object" && "errorCode" in error ? error.errorCode
    : error && typeof error === "object" && "code" in error ? error.code : undefined;
  const code = typeof rawCode === "string" && /^[A-Z0-9_-]{1,64}$/i.test(rawCode) && !rawCode.includes(token)
    ? rawCode : undefined;
  const message = typeof rawMessage === "string"
    ? rawMessage.split(token).join("[redacted]").replace(/\bBearer\s+\S+/gi, "Bearer [redacted]")
      .replace(/[\r\n\t]+/g, " ").trim().slice(0, 500)
    : undefined;
  return { code, message };
}

export async function upstoxFailureDetails(response: Response, token: string): Promise<{ code?: string; message?: string }> {
  if (!response.headers.get("content-type")?.toLowerCase().includes("json")) return {};
  try {
    return extractFailureDetails(await response.json(), token);
  } catch {
    return { message: "Upstox's error details could not be read." };
  }
}

export function requireUpstoxSession(request: Request): string | Response {
  try {
    const token = sessionToken(request);
    if (token) return token;
    return upstoxErrorResponse(new UpstoxHttpError(401, ""), "");
  } catch {
    return sessionConfigurationError();
  }
}

export async function upstoxJson(url: URL, token: string, resource: string, signal: AbortSignal): Promise<unknown> {
  const response = await fetch(url, {
    method: "GET",
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
    },
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    const details = await upstoxFailureDetails(response, token);
    const retryAfter = response.headers.get("retry-after");
    const retryAfterSeconds = response.status === 429
      ? retryAfter && /^\d+$/.test(retryAfter)
        ? Math.max(1, Math.min(86400, Number(retryAfter)))
        : retryAfter && Number.isFinite(Date.parse(retryAfter))
          ? Math.max(1, Math.min(86400, Math.ceil((Date.parse(retryAfter) - Date.now()) / 1000)))
          : 60
      : undefined;
    const reason = [details.code, details.message].filter(Boolean).join(": ");
    const hint = response.status === 429
      ? `Upstox's request rate limit was reached. Wait ${retryAfterSeconds} seconds before retrying; avoid repeated refreshes.`
      : response.status === 403
      ? "Upstox denied access. Check your developer app, account API access and the permissions of this access token."
        + (resource === "quote" || resource === "historical candles"
          ? " A successful account connection does not confirm market-data access." : "")
      : "Check the symbol, exchange and API permissions, then try again.";
    throw new UpstoxHttpError(
      response.status,
      `Upstox could not load ${resource} (HTTP ${response.status}). ${reason ? `${reason}. ` : ""}${hint}`,
      { ...details, resource, type: "http", ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) },
    );
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new UpstoxHttpError(502, `Upstox returned invalid JSON for ${resource}. Please retry.`, {
      resource, type: "invalid-json",
    });
  }
  if (!body || typeof body !== "object" || !("status" in body) || body.status !== "success") {
    const details = extractFailureDetails(body, token);
    const reason = [details.code, details.message].filter(Boolean).join(": ");
    throw new UpstoxHttpError(502, `Upstox returned a failed ${resource} response${reason ? `: ${reason}` : "."}`, {
      ...details, resource, type: "upstream-failure",
    });
  }
  return body;
}

export function upstoxErrorResponse(error: unknown, message: string) {
  const status = error instanceof UpstoxHttpError ? error.status : 502;
  const unauthorized = status === 401;
  const timeout = error instanceof DOMException && error.name === "TimeoutError";
  if (status >= 500) console.error(message);
  return Response.json(
    { error: unauthorized
      ? "Your Upstox session has expired or is missing. Connect to Upstox again."
      : error instanceof UpstoxHttpError ? error.message
      : timeout ? "The Upstox request timed out. Please retry." : message,
      failureType: error instanceof UpstoxHttpError ? error.details.type ?? "http" : timeout ? "timeout" : "request-failed",
      ...(error instanceof UpstoxHttpError && error.details.resource ? { stage: error.details.resource } : {}),
      ...(error instanceof UpstoxHttpError && error.details.code ? { upstreamCode: error.details.code } : {}),
      ...(error instanceof UpstoxHttpError && error.details.message ? { upstreamMessage: error.details.message } : {}),
      ...(error instanceof UpstoxHttpError && error.details.retryAfterSeconds !== undefined ? { retryAfterSeconds: error.details.retryAfterSeconds } : {}),
    },
    { status, headers: unauthorized
      ? { ...sessionResponseHeaders, "Set-Cookie": clearSessionCookie() }
      : { ...sessionResponseHeaders, ...(error instanceof UpstoxHttpError && error.details.retryAfterSeconds !== undefined
        ? { "Retry-After": String(error.details.retryAfterSeconds) } : {}) } },
  );
}
