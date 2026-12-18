import { afterEach, describe, expect, it, vi } from "vitest";
import { cancelTrial, getHealth, listTrials, startTrial, subscribeTrialStream } from "../client";
import { AppApiError } from "../errors";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("API client", () => {
  it("fetches health status", async () => {
    const payload = {
      status: "ok",
      service: "content-integrity-engine",
      llm_mode: "kimi",
      supabase: "connected",
      daytona_configured: true,
      wme_enabled: true,
      active_trials: 0,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 })),
    );

    const res = await getHealth();
    expect(res.status).toBe("ok");
    expect(res.llm_mode).toBe("kimi");
  });

  it("maps network failures to backend_offline AppApiError", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    await expect(getHealth()).rejects.toMatchObject({
      name: "AppApiError",
      kind: "backend_offline",
    });
  });

  it("maps FastAPI 422 validation errors into fieldErrors", async () => {
    const body = {
      detail: [
        { loc: ["body", "query"], msg: "Query must not be blank" },
        { loc: ["body", "documents", 0, "title"], msg: "String should have at least 1 character" },
      ],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(body), {
          status: 422,
          statusText: "Unprocessable Entity",
        }),
      ),
    );

    try {
      await startTrial({ query: " ", documents: [{ title: "", content: "ok" }] });
      expect.unreachable("Should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(AppApiError);
      const apiErr = err as AppApiError;
      expect(apiErr.kind).toBe("validation");
      expect(apiErr.fieldErrors).toEqual([
        { field: "query", message: "Query must not be blank" },
        { field: "documents.0.title", message: "String should have at least 1 character" },
      ]);
    }
  });

  it("classifies 429 rate limits, daytona, and supabase errors distinctly", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: "Concurrency limit reached" }), { status: 429 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: "Daytona sandbox crashed" }), { status: 500 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: "Supabase unavailable" }), { status: 503 }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(listTrials(10, 0)).rejects.toMatchObject({ kind: "rate_limit" });
    await expect(cancelTrial("abc")).rejects.toMatchObject({ kind: "daytona" });
    await expect(listTrials(10, 0)).rejects.toMatchObject({ kind: "supabase" });
  });

  it("falls back to GET /trials/{id} polling when EventSource is unavailable", async () => {
    vi.stubGlobal("EventSource", undefined);
    const completedTrial = {
      id: "trial-9",
      target_ref: "local-rag-agent",
      trial_type: "clean",
      status: "completed",
      score: 95,
      agent_transcript: { query: "Q", final_answer: "A" },
      injection_tags: [],
      document_text: "",
      is_poisoned: false,
      created_at: new Date().toISOString(),
      sandbox_id: null,
      duration_ms: 1200,
      failed_stage: null,
      error_category: null,
      error_summary: null,
      error_detail: null,
      document_count: 1,
      agent_id: null,
      cancelled: false,
      events: [
        {
          event_id: 1,
          trial_id: "trial-9",
          stage: "completed",
          status: "completed",
          timestamp: new Date().toISOString(),
          message: "Done",
          log_line: "[completed]",
          sandbox_id: null,
          failed_stage: null,
          completed_stages: ["validating"],
        },
      ],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify(completedTrial), { status: 200 })),
    );

    const seenStages: string[] = [];
    const donePromise = new Promise<string | null>((resolve) => {
      subscribeTrialStream("trial-9", {
        onEvent: (ev) => seenStages.push(ev.stage),
        onDone: (trial) => resolve(trial?.status ?? null),
        onError: () => resolve(null),
      });
    });

    const finalStatus = await donePromise;
    expect(finalStatus).toBe("completed");
    expect(seenStages).toEqual(["completed"]);
  });
});
