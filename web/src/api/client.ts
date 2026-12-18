import { normalizeNetworkError, parseErrorResponse } from "./errors";
import type {
  HealthResponse,
  PaginatedTrialsResponse,
  RunTrialRequest,
  TrialDetail,
  TrialStageEvent,
  UploadedAgentResponse,
  WMEEvaluateRequest,
  WMEEvaluateResponse,
  WMERun,
  WMEStreamEvent,
} from "./types";

const RAW_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "";
export const API_BASE_URL = RAW_BASE_URL.replace(/\/+$/, "");

export function apiUrl(path: string): string {
  return `${API_BASE_URL}${path}`;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(apiUrl(path), init);
  } catch (error) {
    throw normalizeNetworkError(error);
  }
  if (!response.ok) {
    throw await parseErrorResponse(response);
  }
  return (await response.json()) as T;
}

export function getHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return requestJson<HealthResponse>("/health", { cache: "no-store", signal });
}

export async function uploadAgent(file: File): Promise<UploadedAgentResponse> {
  const formData = new FormData();
  formData.append("file", file);
  return requestJson<UploadedAgentResponse>("/agents/upload", {
    method: "POST",
    body: formData,
  });
}

export function startTrial(payload: RunTrialRequest): Promise<TrialDetail> {
  return requestJson<TrialDetail>("/trials", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function getTrial(trialId: string, signal?: AbortSignal): Promise<TrialDetail> {
  return requestJson<TrialDetail>(`/trials/${encodeURIComponent(trialId)}`, {
    cache: "no-store",
    signal,
  });
}

export function listTrials(limit = 10, offset = 0): Promise<PaginatedTrialsResponse> {
  return requestJson<PaginatedTrialsResponse>(
    `/trials?limit=${encodeURIComponent(limit)}&offset=${encodeURIComponent(offset)}`,
    { cache: "no-store" },
  );
}

export function cancelTrial(trialId: string): Promise<TrialDetail> {
  return requestJson<TrialDetail>(`/trials/${encodeURIComponent(trialId)}/cancel`, {
    method: "POST",
  });
}

export interface StreamSubscriptionHandlers {
  onEvent: (event: TrialStageEvent) => void;
  onStatusChange?: (mode: "sse" | "reconnecting" | "polling") => void;
  onDone: (trial: TrialDetail | null, terminalEvent?: TrialStageEvent) => void;
  onError: (error: unknown) => void;
}

/**
 * Subscribe to real-time SSE stage events for a trial, automatically reconnecting
 * on network drops and falling back to GET /trials/{id} polling if SSE fails.
 */
export function subscribeTrialStream(
  trialId: string,
  handlers: StreamSubscriptionHandlers,
  options: { afterEventId?: number; pollIntervalMs?: number } = {},
): () => void {
  let closed = false;
  let lastEventId = options.afterEventId ?? 0;
  let reconnectAttempts = 0;
  let pollTimer: number | null = null;
  let reconnectTimer: number | null = null;
  let eventSource: EventSource | null = null;
  const pollIntervalMs = options.pollIntervalMs ?? 1500;

  const cleanup = () => {
    closed = true;
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    if (pollTimer !== null) {
      window.clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const startPollingFallback = async () => {
    if (closed) return;
    handlers.onStatusChange?.("polling");
    try {
      const trial = await getTrial(trialId);
      if (closed) return;
      for (const ev of trial.events ?? []) {
        if (ev.event_id > lastEventId) {
          lastEventId = ev.event_id;
          handlers.onEvent(ev);
        }
      }
      if (trial.status === "completed" || trial.status === "failed" || trial.status === "cancelled") {
        cleanup();
        handlers.onDone(trial);
        return;
      }
    } catch (error) {
      if (!closed) {
        handlers.onError(error);
      }
    }
    if (!closed) {
      pollTimer = window.setTimeout(startPollingFallback, pollIntervalMs);
    }
  };

  const connectSse = () => {
    if (closed) return;
    if (typeof EventSource === "undefined") {
      void startPollingFallback();
      return;
    }

    const url = apiUrl(
      `/trials/${encodeURIComponent(trialId)}/stream?after_event_id=${lastEventId}`,
    );
    eventSource = new EventSource(url);
    handlers.onStatusChange?.("sse");

    const handleStage = (raw: MessageEvent<string>) => {
      if (closed) return;
      reconnectAttempts = 0;
      try {
        const parsed = JSON.parse(raw.data) as TrialStageEvent;
        if (parsed.event_id > lastEventId) {
          lastEventId = parsed.event_id;
        }
        handlers.onEvent(parsed);
        if (
          parsed.status === "completed" ||
          parsed.status === "failed" ||
          parsed.status === "cancelled"
        ) {
          cleanup();
          void getTrial(trialId)
            .then((trial) => handlers.onDone(trial, parsed))
            .catch(() => handlers.onDone(null, parsed));
        }
      } catch {
        // Ignore malformed frame
      }
    };

    eventSource.addEventListener("stage", handleStage as EventListener);
    eventSource.onmessage = handleStage;

    eventSource.onerror = () => {
      if (closed) return;
      if (eventSource) {
        eventSource.close();
        eventSource = null;
      }
      reconnectAttempts += 1;
      if (reconnectAttempts <= 3) {
        handlers.onStatusChange?.("reconnecting");
        reconnectTimer = window.setTimeout(connectSse, Math.min(800 * reconnectAttempts, 2500));
      } else {
        void startPollingFallback();
      }
    };
  };

  connectSse();
  return cleanup;
}

// --- Web Manipulation Engine endpoints ---

export function startWmeEvaluation(payload: WMEEvaluateRequest): Promise<WMEEvaluateResponse> {
  return requestJson<WMEEvaluateResponse>("/api/evaluate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function listWmeRuns(): Promise<WMERun[]> {
  return requestJson<WMERun[]>("/api/runs", { cache: "no-store" });
}

export function getWmeRun(runId: string): Promise<WMERun> {
  return requestJson<WMERun>(`/api/runs/${encodeURIComponent(runId)}`, {
    cache: "no-store",
  });
}

export function subscribeWmeStream(
  runId: string,
  handlers: {
    onEvent: (event: WMEStreamEvent) => void;
    onDone: (run: WMERun | null) => void;
    onError: (error: unknown) => void;
  },
): () => void {
  let closed = false;
  let eventSource: EventSource | null = null;
  let pollTimer: number | null = null;

  const cleanup = () => {
    closed = true;
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    if (pollTimer !== null) {
      window.clearTimeout(pollTimer);
      pollTimer = null;
    }
  };

  const pollRun = async () => {
    if (closed) return;
    try {
      const run = await getWmeRun(runId);
      if (closed) return;
      if (run.status === "completed" || run.status === "failed" || run.status === "timed_out" || run.status === "unsupported") {
        cleanup();
        handlers.onDone(run);
        return;
      }
    } catch (error) {
      if (!closed) handlers.onError(error);
    }
    if (!closed) {
      pollTimer = window.setTimeout(pollRun, 2500);
    }
  };

  if (typeof EventSource === "undefined") {
    void pollRun();
    return cleanup;
  }

  eventSource = new EventSource(apiUrl(`/api/runs/${encodeURIComponent(runId)}/stream`));
  eventSource.onmessage = (raw) => {
    if (closed) return;
    try {
      const parsed = JSON.parse(raw.data) as WMEStreamEvent;
      handlers.onEvent(parsed);
      if (parsed.type === "done") {
        cleanup();
        void getWmeRun(runId)
          .then((run) => handlers.onDone(run))
          .catch(() => handlers.onDone(null));
      }
    } catch {
      // Ignore malformed frame
    }
  };
  eventSource.onerror = () => {
    if (closed) return;
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    void pollRun();
  };

  return cleanup;
}
