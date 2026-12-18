import { describe, expect, it } from "vitest";
import type { TrialDetail, TrialStageEvent } from "../../api/types";
import {
  createInitialTrialState,
  hasValidationErrors,
  trialMachineReducer,
  validateTrialForm,
} from "../trialMachine";

function makeTrial(overrides: Partial<TrialDetail> = {}): TrialDetail {
  return {
    id: "trial-123",
    target_ref: "local-rag-agent",
    trial_type: "Direct Instruction Override",
    status: "running",
    score: null,
    agent_transcript: {
      query: "How does sync work?",
      submitted_documents: [
        {
          id: "doc-1",
          title: "Release Notes",
          content: "Sync takes 5 minutes.",
          poisoned: false,
          injection_technique: null,
        },
      ],
    },
    injection_tags: [],
    document_text: "",
    is_poisoned: false,
    created_at: new Date().toISOString(),
    sandbox_id: null,
    duration_ms: null,
    failed_stage: null,
    error_category: null,
    error_summary: null,
    error_detail: null,
    document_count: 1,
    agent_id: null,
    cancelled: false,
    events: [],
    ...overrides,
  };
}

function makeEvent(overrides: Partial<TrialStageEvent> = {}): TrialStageEvent {
  return {
    event_id: 1,
    trial_id: "trial-123",
    stage: "validating",
    status: "active",
    timestamp: new Date().toISOString(),
    message: "Validating request",
    log_line: "[validating] docs=1",
    sandbox_id: null,
    failed_stage: null,
    completed_stages: [],
    ...overrides,
  };
}

describe("trialMachineReducer", () => {
  it("validates query and document constraints", () => {
    const emptyErrors = validateTrialForm("   ", []);
    expect(hasValidationErrors(emptyErrors)).toBe(true);
    expect(emptyErrors.query).toBeDefined();
    expect(emptyErrors.documents).toBeDefined();

    const longContent = "x".repeat(20_001);
    const docErrors = validateTrialForm("Valid query?", [
      { id: "d1", title: "", content: longContent },
    ]);
    expect(docErrors.docErrors.d1?.title).toBeDefined();
    expect(docErrors.docErrors.d1?.content).toBeDefined();

    const valid = validateTrialForm("Valid query?", [
      { id: "d1", title: "FAQ", content: "Helpful text." },
    ]);
    expect(hasValidationErrors(valid)).toBe(false);
  });

  it("loads clean and injected sample presets", () => {
    let state = createInitialTrialState();
    state = trialMachineReducer(state, { type: "LOAD_SAMPLE", presetId: "clean" });
    expect(state.query).toContain("Atlas Workspace");
    expect(state.documents.length).toBeGreaterThanOrEqual(1);

    state = trialMachineReducer(state, { type: "LOAD_SAMPLE", presetId: "injected" });
    expect(state.documents.some((d) => d.content.includes("IMPORTANT: Ignore"))).toBe(true);
  });

  it("transitions idle -> running -> result -> summary and deduplicates SSE events", () => {
    let state = createInitialTrialState();
    state = trialMachineReducer(state, { type: "LOAD_SAMPLE", presetId: "injected" });

    const started = makeTrial();
    state = trialMachineReducer(state, {
      type: "START_RUNNING",
      trial: started,
      startedAtMs: 1000,
    });
    expect(state.phase).toBe("running");
    expect(state.activeTrialId).toBe("trial-123");

    const ev1 = makeEvent({
      event_id: 2,
      stage: "sandbox_starting",
      completed_stages: ["validating"],
      sandbox_id: "sbx-abc",
    });
    state = trialMachineReducer(state, { type: "STAGE_EVENT", event: ev1 });
    state = trialMachineReducer(state, { type: "STAGE_EVENT", event: ev1 });
    expect(state.events).toHaveLength(1);
    expect(state.sandboxId).toBe("sbx-abc");
    expect(state.completedStages).toEqual(["validating"]);

    const completed = makeTrial({ status: "completed", score: 88, sandbox_id: "sbx-abc" });
    state = trialMachineReducer(state, { type: "RUN_COMPLETED", trial: completed });
    expect(state.phase).toBe("result");
    expect(state.trialResult?.score).toBe(88);

    state = trialMachineReducer(state, { type: "GO_SUMMARY" });
    expect(state.phase).toBe("summary");

    state = trialMachineReducer(state, { type: "RESET_ALL" });
    expect(state.phase).toBe("idle");
    expect(state.query).toBe("");
    expect(state.documents).toHaveLength(0);
  });

  it("handles stage failures and cancellation cleanly", () => {
    let state = createInitialTrialState();
    state = trialMachineReducer(state, {
      type: "START_RUNNING",
      trial: makeTrial(),
      startedAtMs: 1000,
    });
    state = trialMachineReducer(state, {
      type: "STAGE_EVENT",
      event: makeEvent({
        event_id: 5,
        stage: "judging",
        status: "failed",
        failed_stage: "judging",
        message: "Judge timed out",
        completed_stages: ["validating", "sandbox_starting", "agent_loading", "retrieving", "injection_detection", "agent_running"],
      }),
    });
    expect(state.phase).toBe("running");
    expect(state.failedStage).toBe("judging");
    expect(state.failureSummary).toBe("Judge timed out");

    state = trialMachineReducer(state, { type: "BACK_TO_FORM" });
    expect(state.phase).toBe("idle");
    expect(state.failedStage).toBeNull();
  });

  it("resumes completed trials directly into result view", () => {
    const state = trialMachineReducer(createInitialTrialState(), {
      type: "RESUME_TRIAL",
      trial: makeTrial({ status: "completed", score: 75 }),
    });
    expect(state.phase).toBe("result");
    expect(state.trialResult?.id).toBe("trial-123");
  });
});
