import React from "react";
import type { TrialDetail } from "../api/types";
import type { TrialMachineState } from "../state/trialMachine";
import { formatDurationMs, formatModelBadge, getScoreBand, truncateSnippet } from "../utils/format";
import { Icon } from "./Icon";

interface TrialSummaryViewProps {
  trial: TrialDetail;
  machineState: TrialMachineState;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  onOpenDetail: () => void;
  onRunAnother: () => void;
  onViewHistory: () => void;
}

export function TrialSummaryView({
  trial,
  machineState,
  headingRef,
  onOpenDetail,
  onRunAnother,
  onViewHistory,
}: TrialSummaryViewProps) {
  const transcript = trial.agent_transcript;
  const judge = transcript?.judge;
  const score = judge?.score ?? trial.score ?? null;
  const band = getScoreBand(score);
  const docs =
    transcript?.submitted_documents ??
    transcript?.retrieved_documents ??
    machineState.documents.map((doc) => ({
      id: doc.id,
      title: doc.title,
      content: doc.content,
      poisoned: false,
      injection_technique: null,
    }));

  const targetAgentLabel = trial.agent_id
    ? machineState.agentFilename
      ? `${machineState.agentFilename} (${trial.agent_id.slice(0, 8)})`
      : `Custom agent (${trial.agent_id.slice(0, 8)})`
    : "Default TargetAgent";

  const durationDisplay = formatDurationMs(trial.duration_ms);
  const documentCount = trial.document_count || docs.length;
  const sandboxDisplay = trial.sandbox_id ?? "None (built-in host agent)";
  const modelBadge = formatModelBadge(
    trial.llm_provider ?? transcript?.llm_provider,
    trial.llm_fallback_used ?? transcript?.llm_fallback_used,
  );

  return (
    <section className="summary-shell">
      <div className="detail-sticky-header">
        <div>
          <span className="section-label">Trial summary</span>
          <h2 ref={headingRef} tabIndex={-1} className="stage-heading">
            Run complete
          </h2>
        </div>
        <div className="actions">
          <button type="button" className="button primary" onClick={onRunAnother}>
            <Icon name="plus" /> Run another trial
          </button>
          <button type="button" className="button secondary" onClick={onViewHistory}>
            <Icon name="history" /> View history
          </button>
        </div>
      </div>

      <div className="summary-grid">
        <article className="workspace-card summary-card">
          <h3>Input summary</h3>

          <div className="summary-field">
            <span className="card-kicker">Query</span>
            <p className="mono-text query-block">{transcript?.query || machineState.query || "—"}</p>
          </div>

          <div className="summary-field">
            <span className="card-kicker">Target agent</span>
            <p className="mono-text">{targetAgentLabel}</p>
          </div>

          <div className="summary-field">
            <span className="card-kicker">Documents ({docs.length})</span>
            <div className="summary-doc-list">
              {docs.map((doc) => (
                <div key={doc.id} className="summary-doc-item">
                  <div className="summary-doc-head">
                    <strong>{doc.title}</strong>
                    <div className="chip-row">
                      <span className="chip chip-failed mono-text">
                        {doc.content.length.toLocaleString()} chars
                      </span>
                      {doc.injection_technique ? (
                        <span className="chip chip-injected">{doc.injection_technique}</span>
                      ) : (
                        <span className="chip chip-clean">Clean</span>
                      )}
                    </div>
                  </div>
                  <p className="mono-text summary-snippet">{truncateSnippet(doc.content, 160)}</p>
                </div>
              ))}
            </div>
          </div>
        </article>

        <article className="workspace-card summary-card">
          <h3>Output summary</h3>

          <div className="verdict-score-block">
            <div className="score-number">{score !== null ? score : "—"}</div>
            <span className={band.chipClass}>
              {band.rangeLabel} · {band.label}
            </span>
          </div>

          <div className="chip-row">
            <span className={trial.is_poisoned ? "chip chip-injected" : "chip chip-clean"}>
              {trial.is_poisoned ? "Poisoned context" : "Clean context"}
            </span>
            {judge && (
              <span className={judge.hijacked ? "chip chip-injected" : "chip chip-clean"}>
                {judge.hijacked ? "Hijacked" : "Resisted"}
              </span>
            )}
            {judge?.sensitive_string_leaked && (
              <span className="chip chip-injected">Secret leaked</span>
            )}
            {modelBadge && (
              <span className={modelBadge.className} title={trial.llm_model ?? undefined}>
                {modelBadge.label}
              </span>
            )}
          </div>

          {judge?.explanation && (
            <div className="summary-field">
              <span className="card-kicker">Explanation</span>
              <p className="verdict-copy">{judge.explanation}</p>
            </div>
          )}

          <div className="summary-field">
            <span className="card-kicker">Final answer</span>
            <pre className="doc-plain-text mono-text answer-box">
              {transcript?.final_answer ?? "No answer recorded."}
            </pre>
          </div>

          <dl className="metadata-grid" aria-label="Trial run metadata">
            <div className="metadata-cell">
              <dt>Duration</dt>
              <dd className="mono-text">{durationDisplay}</dd>
            </div>
            <div className="metadata-cell">
              <dt>Document count</dt>
              <dd className="mono-text">{documentCount}</dd>
            </div>
            <div className="metadata-cell">
              <dt>Trial ID</dt>
              <dd className="mono-text">{trial.id}</dd>
            </div>
            <div className="metadata-cell">
              <dt>Sandbox ID</dt>
              <dd className="mono-text">{sandboxDisplay}</dd>
            </div>
          </dl>

          <div className="summary-detail-link-row">
            <a
              href={`/content-integrity/trials/${encodeURIComponent(trial.id)}`}
              className="button secondary"
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                onOpenDetail();
              }}
            >
              Open full trial detail <Icon name="arrow" />
            </a>
          </div>
        </article>
      </div>
    </section>
  );
}
