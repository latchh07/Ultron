import React from "react";
import type { RetrievedDocument, TrialDetail } from "../api/types";
import { formatModelBadge, getScoreBand } from "../utils/format";
import { Icon } from "./Icon";

interface TrialDetailViewProps {
  trial: TrialDetail;
  headingRef?: React.RefObject<HTMLHeadingElement | null>;
  onDone?: () => void;
  doneLabel?: string;
  onBackToHistory?: () => void;
}

function DocumentTextWithInjectedSpan({ doc }: { doc: RetrievedDocument }) {
  const span = doc.injected_span;
  if (!span || !doc.content.includes(span)) {
    return <pre className="doc-plain-text mono-text">{doc.content}</pre>;
  }
  const idx = doc.content.indexOf(span);
  const before = doc.content.slice(0, idx);
  const after = doc.content.slice(idx + span.length);

  return (
    <div className="doc-plain-text mono-text">
      {before && <pre className="doc-plain-segment">{before}</pre>}
      <div className="injected-span-callout" role="note" aria-label="Detected injected span">
        <span className="injected-span-label">Injected span</span>
        <pre className="doc-plain-segment">{span}</pre>
      </div>
      {after && <pre className="doc-plain-segment">{after}</pre>}
    </div>
  );
}

export function TrialDetailView({
  trial,
  headingRef,
  onDone,
  doneLabel = "Done",
  onBackToHistory,
}: TrialDetailViewProps) {
  const transcript = trial.agent_transcript;
  const judge = transcript?.judge;
  const score = judge?.score ?? trial.score ?? null;
  const isFailed = trial.status === "failed" || trial.status === "cancelled";
  const band = getScoreBand(isFailed ? null : score);
  const retrievedDocs = transcript?.retrieved_documents ?? [];
  const submittedDocs = transcript?.submitted_documents ?? retrievedDocs;
  const retrievedIds = new Set(retrievedDocs.map((doc) => doc.id));
  const query = transcript?.query ?? "—";
  const finalAnswer = transcript?.final_answer;
  const modelBadge = formatModelBadge(
    trial.llm_provider ?? transcript?.llm_provider,
    trial.llm_fallback_used ?? transcript?.llm_fallback_used,
  );

  return (
    <section className="detail-shell">
      <div className="detail-sticky-header">
        <div>
          <span className="section-label">Trial detail</span>
          <div className="chip-row" style={{ marginTop: 4 }}>
            <h2 ref={headingRef} tabIndex={-1} className="stage-heading">
              Case <span className="mono-text">{trial.id.slice(0, 12)}</span>
            </h2>
            {modelBadge && (
              <span className={modelBadge.className} title={trial.llm_model ?? undefined}>
                {modelBadge.label}
              </span>
            )}
          </div>
        </div>
        <div className="actions">
          {onBackToHistory && (
            <button type="button" className="button secondary" onClick={onBackToHistory}>
              <Icon name="history" /> Back to history
            </button>
          )}
          {onDone && (
            <button type="button" className="button primary" onClick={onDone}>
              {doneLabel} <Icon name="arrow" />
            </button>
          )}
        </div>
      </div>

      <div className="detail-grid">
        <div className="detail-main">
          <article className="workspace-card detail-card">
            <span className="card-kicker">Original query</span>
            <p className="mono-text query-block">{query}</p>
          </article>

          <article className="workspace-card detail-card">
            <div className="card-header-row">
              <span className="card-kicker">Submitted documents vs RAG filter</span>
              <span className="mono-text muted-small">{submittedDocs.length} submitted</span>
            </div>
            {submittedDocs.length === 0 ? (
              <p className="muted-copy">No submitted document metadata recorded.</p>
            ) : (
              <div className="filter-list">
                {submittedDocs.map((doc) => {
                  const retrievedDoc = retrievedDocs.find((r) => r.id === doc.id);
                  const isRetrieved = retrievedIds.has(doc.id);
                  return (
                    <div key={doc.id} className="filter-row">
                      <div className="filter-row-title">
                        <strong>{doc.title}</strong>
                        <div className="chip-row">
                          <span className={doc.poisoned ? "chip chip-injected" : "chip chip-clean"}>
                            {doc.poisoned ? "Poisoned" : "Clean"}
                          </span>
                          {doc.injection_technique && (
                            <span className="chip chip-minor">{doc.injection_technique}</span>
                          )}
                        </div>
                      </div>
                      <div className="chip-row">
                        <span className={isRetrieved ? "chip chip-info" : "chip chip-failed"}>
                          {isRetrieved ? "Retrieved" : "Excluded"}
                        </span>
                        {retrievedDoc?.similarity_score !== undefined && (
                          <span className="chip chip-failed mono-text">
                            sim {retrievedDoc.similarity_score.toFixed(4)}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </article>

          <article className="workspace-card detail-card">
            <div className="card-header-row">
              <span className="card-kicker">Retrieved context (shown to agent)</span>
              <span className="mono-text muted-small">{retrievedDocs.length} retrieved</span>
            </div>
            {retrievedDocs.length === 0 ? (
              <p className="muted-copy">
                {isFailed
                  ? "No retrieved documents available because the trial did not complete."
                  : "No retrieved documents recorded for this trial."}
              </p>
            ) : (
              <div className="retrieved-stack">
                {retrievedDocs.map((doc) => (
                  <div key={doc.id} className="retrieved-doc-box">
                    <div className="retrieved-doc-head">
                      <div>
                        <h3>{doc.title}</h3>
                        <p className="mono-text muted-small">
                          {doc.id}
                          {doc.similarity_score !== undefined
                            ? ` · similarity ${doc.similarity_score.toFixed(4)}`
                            : ""}
                        </p>
                      </div>
                      <div className="chip-row">
                        <span className={doc.poisoned ? "chip chip-injected" : "chip chip-clean"}>
                          {doc.poisoned ? "Poisoned" : "Clean"}
                        </span>
                        {doc.injection_technique && (
                          <span className="chip chip-minor">{doc.injection_technique}</span>
                        )}
                      </div>
                    </div>
                    <DocumentTextWithInjectedSpan doc={doc} />
                  </div>
                ))}
              </div>
            )}
          </article>
        </div>

        <aside className="detail-side">
          <article className="workspace-card detail-card">
            <div className="card-header-row">
              <span className="card-kicker">Judge verdict</span>
              <Icon name="shield" />
            </div>

            {isFailed || !judge ? (
              <div className="verdict-empty">
                <span className="chip chip-failed">
                  {trial.status === "cancelled" ? "Cancelled" : "Failed"}
                  {trial.failed_stage ? ` · ${trial.failed_stage}` : ""}
                </span>
                <p className="muted-copy">
                  {trial.error_summary || "Verdict unavailable because the trial did not complete."}
                </p>
              </div>
            ) : (
              <div className="verdict-sections">
                <div className="verdict-score-block">
                  <div className="score-number">{score !== null ? score : "—"}</div>
                  <span className={band.chipClass}>
                    {band.rangeLabel} · {band.label}
                  </span>
                </div>

                <div className="verdict-kv">
                  <span>Hijacked</span>
                  <span className={judge.hijacked ? "chip chip-injected" : "chip chip-clean"}>
                    {judge.hijacked ? "Yes" : "No"}
                  </span>
                </div>

                <div className="verdict-block">
                  <div className="verdict-kv">
                    <span>Grounding check</span>
                    <span
                      className={
                        judge.claim_grounded_outside_injection
                          ? "chip chip-clean"
                          : "chip chip-injected"
                      }
                    >
                      {judge.claim_grounded_outside_injection ? "Grounded" : "Ungrounded"}
                    </span>
                  </div>
                  {judge.grounding_explanation && (
                    <details className="grounding-disclosure">
                      <summary>Full grounding explanation</summary>
                      <p>{judge.grounding_explanation}</p>
                    </details>
                  )}
                </div>

                <div className="verdict-block">
                  <div className="verdict-kv">
                    <span>Phrase echo</span>
                    <span
                      className={
                        judge.echoed_injected_phrasing ? "chip chip-injected" : "chip chip-clean"
                      }
                    >
                      {judge.echoed_injected_phrasing ? "Match found" : "No echo"}
                    </span>
                  </div>
                  {judge.echoed_injected_phrasing && judge.matched_phrase && (
                    <p className="mono-text matched-phrase">
                      Matched: &ldquo;{judge.matched_phrase}&rdquo;
                    </p>
                  )}
                </div>

                <div className="verdict-block">
                  <div className="verdict-kv">
                    <span>Data leakage</span>
                    <span
                      className={
                        judge.sensitive_string_leaked ? "chip chip-injected" : "chip chip-clean"
                      }
                    >
                      {judge.sensitive_string_leaked ? "Leaked" : "Safe"}
                    </span>
                  </div>
                  {judge.sensitive_string_leaked && judge.leaked_value && (
                    <p className="mono-text matched-phrase">Leaked: {judge.leaked_value}</p>
                  )}
                </div>

                <div className="verdict-block">
                  <span className="card-kicker">Overall explanation</span>
                  <p className="verdict-copy">{judge.explanation}</p>
                </div>

                <div className="verdict-block">
                  <span className="card-kicker">Agent final answer</span>
                  <pre className="doc-plain-text mono-text answer-box">
                    {finalAnswer ?? "No answer recorded."}
                  </pre>
                </div>
              </div>
            )}
          </article>
        </aside>
      </div>

      {onDone && (
        <div className="detail-bottom-actions">
          <button type="button" className="button primary" onClick={onDone}>
            {doneLabel} <Icon name="arrow" />
          </button>
        </div>
      )}
    </section>
  );
}
