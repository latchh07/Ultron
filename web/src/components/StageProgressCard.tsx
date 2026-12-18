import { useEffect, useState } from "react";
import { PIPELINE_STAGES, type PipelineStage } from "../api/types";
import type { TrialMachineState } from "../state/trialMachine";
import { calculateProgressPercent, formatStageLabel } from "../utils/format";
import { Icon } from "./Icon";

interface StageProgressCardProps {
  state: TrialMachineState;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  onCancel: () => void;
  onRetry: () => void;
  onBack: () => void;
}

export function StageProgressCard({
  state,
  headingRef,
  onCancel,
  onRetry,
  onBack,
}: StageProgressCardProps) {
  const [elapsedSec, setElapsedSec] = useState<number>(() =>
    state.startedAtMs ? Math.max(0, Math.floor((Date.now() - state.startedAtMs) / 1000)) : 0,
  );

  const isFailed = Boolean(state.failureSummary) && !state.cancelled;
  const isCancelled = state.cancelled;
  const isTerminalError = isFailed || isCancelled;

  useEffect(() => {
    if (!state.startedAtMs || isTerminalError) return;
    const update = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - state.startedAtMs!) / 1000)));
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [state.startedAtMs, isTerminalError]);

  const progressPct = calculateProgressPercent(state.completedStages);
  const completedCount = state.completedStages.length;

  const lastLogForStage = (stage: PipelineStage) => {
    for (let i = state.events.length - 1; i >= 0; i -= 1) {
      if (state.events[i].stage === stage) return state.events[i];
    }
    return undefined;
  };

  return (
    <section className="workspace-card stage-card" aria-live="polite">
      <div className="card-header-row">
        <div>
          <span className="section-label">
            {isCancelled ? "Trial cancelled" : isFailed ? "Trial failed" : "Live execution"}
          </span>
          <h2 ref={headingRef} tabIndex={-1} className="stage-heading">
            {isCancelled
              ? "Trial cancelled"
              : isFailed
                ? "Trial stopped with an error"
                : "Trial in progress"}
          </h2>
        </div>

        <div className="progress-meta-pills">
          <span className="chip chip-info mono-text">
            <Icon name="clock" /> {elapsedSec}s elapsed
          </span>
          {state.activeTrialId && (
            <span className="chip chip-failed mono-text" title={state.activeTrialId}>
              ID: {state.activeTrialId.slice(0, 8)}
            </span>
          )}
          {state.sandboxId && (
            <span className="chip chip-info mono-text" title={state.sandboxId}>
              Sandbox: {state.sandboxId.slice(0, 10)}
            </span>
          )}
        </div>
      </div>

      {!isTerminalError && (
        <div className="progress-section">
          <div className="progress-label-row">
            <span>
              {state.activeStage ? formatStageLabel(state.activeStage) : "Starting pipeline..."}
            </span>
            <span className="mono-text">
              {completedCount}/{PIPELINE_STAGES.length} stages ({progressPct}%)
              {state.streamMode === "polling"
                ? " · polling"
                : state.streamMode === "reconnecting"
                  ? " · reconnecting"
                  : ""}
            </span>
          </div>
          <div
            className="progress-track"
            role="progressbar"
            aria-label="Trial pipeline progress"
            aria-valuemin={0}
            aria-valuemax={PIPELINE_STAGES.length}
            aria-valuenow={completedCount}
          >
            <div className="progress-fill" style={{ width: `${progressPct}%` }} />
          </div>
        </div>
      )}

      {isTerminalError && (
        <div className="error-banner" role="alert">
          <div className="error-banner-head">
            <Icon name="alert" className="error-icon" />
            <div>
              <strong>
                {isCancelled
                  ? "Trial cancelled"
                  : `Failed at stage: ${formatStageLabel(state.failedStage)}`}
              </strong>
              <p>{state.failureSummary}</p>
            </div>
          </div>
          {state.failureDetail && (
            <details className="error-details">
              <summary>Details</summary>
              <pre className="mono-text">{state.failureDetail}</pre>
            </details>
          )}
        </div>
      )}

      <ol className="stage-list" aria-label="Pipeline stages">
        {PIPELINE_STAGES.map((stage) => {
          const isDone = state.completedStages.includes(stage);
          const isFailedHere = (isFailed || isCancelled) && state.failedStage === stage;
          const isActive = !isTerminalError && state.activeStage === stage;
          const stageEvent = lastLogForStage(stage);

          let rowClass = "stage-item stage-upcoming";
          if (isDone) rowClass = "stage-item stage-done";
          else if (isFailedHere) rowClass = "stage-item stage-failed";
          else if (isActive) rowClass = "stage-item stage-active";

          return (
            <li key={stage} className={rowClass}>
              <span className="stage-marker" aria-hidden="true">
                {isDone ? (
                  <Icon name="check" />
                ) : isFailedHere ? (
                  <Icon name="alert" />
                ) : isActive ? (
                  <Icon name="spinner" className="spin" />
                ) : (
                  <span className="stage-dot" />
                )}
              </span>
              <div className="stage-body">
                <div className="stage-title-row">
                  <strong>
                    {stage === "sandbox_starting" && !state.agentId && !state.sandboxId
                      ? "Execution environment (host agent)"
                      : formatStageLabel(stage)}
                  </strong>
                  {stageEvent && (
                    <time className="mono-text stage-time" dateTime={stageEvent.timestamp}>
                      {new Date(stageEvent.timestamp).toLocaleTimeString()}
                    </time>
                  )}
                </div>
                {(isActive || isDone || isFailedHere) && stageEvent && (
                  <>
                    <p className="stage-message">{stageEvent.message}</p>
                    <p className="mono-text stage-log">{stageEvent.log_line}</p>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ol>

      <div className="card-footer-actions">
        {isTerminalError ? (
          <>
            <button type="button" className="button primary" onClick={onRetry}>
              Retry trial
            </button>
            <button type="button" className="button secondary" onClick={onBack}>
              Back to form
            </button>
          </>
        ) : (
          <button
            type="button"
            className="button secondary"
            onClick={onCancel}
            disabled={state.cancelling}
          >
            <Icon name="stop" />
            {state.cancelling ? "Cancelling..." : "Cancel"}
          </button>
        )}
      </div>
    </section>
  );
}
