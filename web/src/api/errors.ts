export type ApiErrorKind =
  | "backend_offline"
  | "validation"
  | "rate_limit"
  | "timeout"
  | "llm"
  | "daytona"
  | "supabase"
  | "not_found"
  | "server_error";

export interface FieldErrorItem {
  field: string;
  message: string;
}

export class AppApiError extends Error {
  constructor(
    message: string,
    public readonly kind: ApiErrorKind,
    public readonly status?: number,
    public readonly details?: string,
    public readonly fieldErrors: FieldErrorItem[] = [],
  ) {
    super(message);
    this.name = "AppApiError";
  }
}

function classifyDetail(status: number, detail: string): { kind: ApiErrorKind; message: string } {
  const lower = detail.toLowerCase();
  if (status === 404) {
    return { kind: "not_found", message: "The requested resource was not found." };
  }
  if (status === 422 || status === 400 || status === 413) {
    return { kind: "validation", message: detail || "Please check your inputs and try again." };
  }
  if (status === 429) {
    return {
      kind: "rate_limit",
      message: detail || "Too many active trials or requests. Please wait a moment.",
    };
  }
  if (lower.includes("timeout")) {
    return { kind: "timeout", message: "The backend timed out waiting on a model or sandbox." };
  }
  if (lower.includes("daytona") || lower.includes("sandbox")) {
    return { kind: "daytona", message: "The Daytona execution sandbox encountered an error." };
  }
  if (lower.includes("supabase")) {
    return { kind: "supabase", message: "The trial database (Supabase) is temporarily unavailable." };
  }
  if (
    lower.includes("kimi") ||
    lower.includes("qwen") ||
    lower.includes("llm") ||
    lower.includes("model provider")
  ) {
    return { kind: "llm", message: "The configured AI model provider failed to respond." };
  }
  return {
    kind: "server_error",
    message: "The backend reported an internal error while processing the request.",
  };
}

function extractFastApiFieldErrors(rawDetail: unknown): {
  summary: string;
  fieldErrors: FieldErrorItem[];
} {
  if (typeof rawDetail === "string") {
    return { summary: rawDetail, fieldErrors: [] };
  }
  if (Array.isArray(rawDetail)) {
    const fieldErrors: FieldErrorItem[] = rawDetail.map((item) => {
      const loc = Array.isArray((item as { loc?: unknown[] }).loc)
        ? ((item as { loc: unknown[] }).loc
            .filter((part) => part !== "body")
            .map(String)
            .join(".") || "form")
        : "form";
      const msg = String((item as { msg?: unknown }).msg || "Invalid value");
      return { field: loc, message: msg };
    });
    const summary = fieldErrors.map((err) => `${err.field}: ${err.message}`).join("; ");
    return { summary: summary || "Validation failed", fieldErrors };
  }
  return { summary: "", fieldErrors: [] };
}

export async function parseErrorResponse(response: Response): Promise<AppApiError> {
  let rawDetail: unknown = response.statusText;
  try {
    const body = (await response.json()) as { detail?: unknown };
    if (body && body.detail !== undefined) {
      rawDetail = body.detail;
    }
  } catch {
    // Non-JSON response body; fall back to statusText
  }

  const { summary, fieldErrors } = extractFastApiFieldErrors(rawDetail);
  const classified = classifyDetail(response.status, summary || response.statusText);
  return new AppApiError(
    classified.message,
    classified.kind,
    response.status,
    summary && summary !== classified.message ? summary : `HTTP ${response.status} ${response.statusText}`.trim(),
    fieldErrors,
  );
}

export function normalizeNetworkError(error: unknown): AppApiError {
  if (error instanceof AppApiError) {
    return error;
  }
  if (error instanceof DOMException && error.name === "AbortError") {
    return new AppApiError(
      "The request timed out before the server responded.",
      "timeout",
      undefined,
      error.message,
    );
  }
  const detail = error instanceof Error ? error.message : String(error);
  return new AppApiError(
    "Cannot reach the FastAPI backend. Check that uvicorn is running and try again.",
    "backend_offline",
    undefined,
    detail,
  );
}
