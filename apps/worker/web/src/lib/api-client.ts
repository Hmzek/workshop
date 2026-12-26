import { ApiError } from "./api-errors";
import { authHeaders } from "./session";

export {
  ApiError,
  DiagnosticError,
  formatApiErrorMessage,
  formatEmbeddedApiError,
  formatUnverifiedClientMessage,
  formatUserError,
  formatUserErrorDetail,
  type ReportError,
  type ReportRequiredError,
  type UserFacingError,
  withErrorPrefix,
} from "./api-errors";

async function throwApiError(response: Response): Promise<never> {
  let message = "";
  let code: string | null = null;
  let details: unknown;
  let requestId: string | null = null;
  try {
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null && !Array.isArray(body)) {
      if ("error" in body && typeof body.error === "object" && body.error !== null && !Array.isArray(body.error)) {
        if ("message" in body.error && typeof body.error.message === "string") message = body.error.message;
        if ("code" in body.error && typeof body.error.code === "string") code = body.error.code;
        if ("details" in body.error) details = body.error.details;
        if ("requestId" in body.error && typeof body.error.requestId === "string" && body.error.requestId.trim()) {
          requestId = body.error.requestId.trim();
        }
      }
    }
  } catch {
    /* non-json error */
  }
  if (!requestId) {
    const headerId = response.headers?.get?.("x-request-id")?.trim() || response.headers?.get?.("cf-ray")?.trim();
    if (headerId) requestId = headerId;
  }
  throw new ApiError(response.status, response.statusText, code, message, details, requestId);
}

export async function requestJsonWithHeaders<T>(
  path: string,
  init: RequestInit = {},
  publicRead = false,
): Promise<{ data: T; headers: Headers }> {
  const response = await fetch(path, {
    ...init,
    ...(publicRead ? { credentials: "omit" as const } : {}),
    headers: { accept: "application/json", ...(publicRead ? {} : authHeaders()), ...(init.headers ?? {}) },
  });
  if (!response.ok) await throwApiError(response);
  if (response.status === 204) return { data: undefined as T, headers: response.headers };
  return { data: (await response.json()) as T, headers: response.headers };
}

export async function requestJson<T>(path: string, init: RequestInit = {}, publicRead = false): Promise<T> {
  const result = await requestJsonWithHeaders<T>(path, init, publicRead);
  return result.data;
}

export function jsonRequest<T>(
  path: string,
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  body: unknown,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  return requestJson<T>(path, {
    method,
    headers: { "content-type": "application/json", ...(extraHeaders ?? {}) },
    body: JSON.stringify(body),
  });
}

function isSameOriginUrl(url: string): boolean {
  try {
    if (typeof location === "undefined") {
      return url.startsWith("/") && !url.startsWith("//");
    }
    return new URL(url, location.origin).origin === location.origin;
  } catch {
    return false;
  }
}

export async function requestBlob(url: string): Promise<Blob> {
  const response = await fetch(url, { headers: isSameOriginUrl(url) ? authHeaders() : {} });
  if (!response.ok) await throwApiError(response);
  return response.blob();
}

export async function requestReleaseFile(url: string, extraHeaders: Record<string, string>): Promise<ArrayBuffer> {
  const headers = isSameOriginUrl(url) ? { ...authHeaders(), ...(extraHeaders ?? {}) } : {};
  const response = await fetch(url, { headers, redirect: "error" });
  if (!response.ok) await throwApiError(response);
  return response.arrayBuffer();
}
