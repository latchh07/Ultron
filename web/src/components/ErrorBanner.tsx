import { AppApiError } from "../api/errors";
import { Icon } from "./Icon";

interface ErrorBannerProps {
  error: unknown;
  title?: string;
}

export function ErrorBanner({ error, title }: ErrorBannerProps) {
  if (!error) return null;

  let heading = title || "Request failed";
  let message: string;
  let details: string | undefined;

  if (error instanceof AppApiError) {
    message = error.message;
    details = error.details;
    if (error.kind === "backend_offline") heading = title || "Backend unreachable";
    else if (error.kind === "validation") heading = title || "Validation error";
    else if (error.kind === "rate_limit") heading = title || "Rate or concurrency limit";
    else if (error.kind === "timeout") heading = title || "Request timed out";
    else if (error.kind === "daytona") heading = title || "Sandbox error";
    else if (error.kind === "supabase") heading = title || "Database error";
    else if (error.kind === "llm") heading = title || "Model provider error";
  } else if (error instanceof Error) {
    message = error.message;
  } else {
    message = String(error);
  }

  return (
    <div className="error-banner" role="alert">
      <div className="error-banner-head">
        <Icon name="alert" className="error-icon" />
        <div>
          <strong>{heading}</strong>
          <p>{message}</p>
        </div>
      </div>
      {details && (
        <details className="error-details">
          <summary>Details</summary>
          <pre className="mono-text">{details}</pre>
        </details>
      )}
    </div>
  );
}
