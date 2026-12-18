import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
  cancelTrial,
  getTrial,
  startTrial,
  subscribeTrialStream,
  uploadAgent,
} from "../api/client";
import { AppApiError } from "../api/errors";
import type { TrialDetail } from "../api/types";
import {
  createInitialTrialState,
  hasValidationErrors,
  SAMPLE_PRESETS,
  trialMachineReducer,
  validateTrialForm,
} from "../state/trialMachine";
import {
  extractDocumentFromFile,
  MAX_DOCUMENT_CHARS,
  MAX_DOCUMENTS,
} from "../utils/extractDocument";
import { ErrorBanner } from "./ErrorBanner";
import { Icon } from "./Icon";
import { StageProgressCard } from "./StageProgressCard";
import { TrialDetailView } from "./TrialDetailView";
import { TrialSummaryView } from "./TrialSummaryView";

interface ContentIntegrityPageProps {
  onNavigate: (path: string, options?: { replace?: boolean }) => void;
  onTrialCreated?: (trialId: string) => void;
}

function readTrialQueryParam(): string | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  return params.get("trial");
}

function syncTrialQueryParam(trialId: string | null) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (trialId) {
    url.searchParams.set("trial", trialId);
  } else {
    url.searchParams.delete("trial");
  }
  window.history.replaceState({}, "", `${url.pathname}${url.search}`);
}

export function ContentIntegrityPage({
  onNavigate,
  onTrialCreated,
}: ContentIntegrityPageProps) {
  const [state, dispatch] = useReducer(trialMachineReducer, undefined, createInitialTrialState);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [showValidation, setShowValidation] = useState(false);
  const [uploadingAgent, setUploadingAgent] = useState(false);
  const [agentError, setAgentError] = useState<unknown>(null);
  const [extractingFiles, setExtractingFiles] = useState(false);
  const [fileErrors, setFileErrors] = useState<string[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [sampleMenuOpen, setSampleMenuOpen] = useState(false);
  const [resumingError, setResumingError] = useState<unknown>(null);

  const idleHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const runningHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const resultHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const summaryHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const prevPhaseRef = useRef(state.phase);
  const unsubscribeRef = useRef<(() => void) | null>(null);

  // Move keyboard focus to the new phase heading on transitions
  useEffect(() => {
    if (prevPhaseRef.current === state.phase) return;
    prevPhaseRef.current = state.phase;
    const targetRef =
      state.phase === "idle"
        ? idleHeadingRef
        : state.phase === "running"
          ? runningHeadingRef
          : state.phase === "result"
            ? resultHeadingRef
            : summaryHeadingRef;
    requestAnimationFrame(() => {
      targetRef.current?.focus();
    });
  }, [state.phase]);

  const attachStream = useCallback(
    (trialId: string, afterEventId = 0) => {
      unsubscribeRef.current?.();
      unsubscribeRef.current = subscribeTrialStream(
        trialId,
        {
          onEvent: (event) => {
            dispatch({ type: "STAGE_EVENT", event });
          },
          onStatusChange: (mode) => {
            dispatch({ type: "SET_STREAM_MODE", mode });
          },
          onDone: (trial, terminalEvent) => {
            if (trial && trial.status === "completed") {
              onTrialCreated?.(trial.id);
              dispatch({ type: "RUN_COMPLETED", trial });
              return;
            }
            if (trial && (trial.status === "failed" || trial.status === "cancelled")) {
              dispatch({
                type: "RUN_FAILED",
                stage: trial.failed_stage ?? terminalEvent?.failed_stage ?? null,
                summary:
                  trial.error_summary ??
                  terminalEvent?.message ??
                  (trial.status === "cancelled" ? "Trial cancelled." : "Trial failed."),
                detail: trial.error_detail ?? terminalEvent?.log_line,
                cancelled: trial.status === "cancelled" || trial.cancelled,
              });
              return;
            }
            if (terminalEvent?.status === "failed" || terminalEvent?.status === "cancelled") {
              dispatch({
                type: "RUN_FAILED",
                stage: terminalEvent.failed_stage ?? terminalEvent.stage,
                summary: terminalEvent.message,
                detail: terminalEvent.log_line,
                cancelled: terminalEvent.status === "cancelled",
              });
            }
          },
          onError: (err) => {
            dispatch({
              type: "RUN_FAILED",
              stage: state.activeStage,
              summary:
                err instanceof AppApiError
                  ? err.message
                  : "Lost connection while monitoring trial progress.",
              detail: err instanceof AppApiError ? err.details : undefined,
            });
          },
        },
        { afterEventId },
      );
    },
    [onTrialCreated, state.activeStage],
  );

  // Resume active/completed trial from ?trial=<id> on refresh
  useEffect(() => {
    const resumeId = readTrialQueryParam();
    if (!resumeId) return;
    let active = true;
    void getTrial(resumeId)
      .then((trial: TrialDetail) => {
        if (!active) return;
        dispatch({ type: "RESUME_TRIAL", trial });
        if (trial.status === "running" || trial.status === "pending") {
          const lastId =
            trial.events && trial.events.length > 0
              ? trial.events[trial.events.length - 1].event_id
              : 0;
          attachStream(trial.id, lastId);
        }
      })
      .catch((err) => {
        if (!active) return;
        setResumingError(err);
      });
    return () => {
      active = false;
    };
  }, [attachStream]);

  useEffect(() => {
    return () => {
      unsubscribeRef.current?.();
    };
  }, []);

  const validation = validateTrialForm(state.query, state.documents);

  const serverFieldMap = new Map<string, string>();
  if (submitError instanceof AppApiError) {
    for (const err of submitError.fieldErrors) {
      serverFieldMap.set(err.field, err.message);
    }
  }

  async function processFiles(files: File[]) {
    if (files.length === 0) return;
    const availableSlots = Math.max(0, MAX_DOCUMENTS - state.documents.length);
    const accepted = files.slice(0, availableSlots);
    const errors: string[] = files
      .slice(accepted.length)
      .map((file) => `${file.name}: skipped (maximum ${MAX_DOCUMENTS} documents per trial).`);

    setExtractingFiles(true);
    const extractedDocs: { title: string; content: string }[] = [];
    for (const file of accepted) {
      try {
        const extracted = await extractDocumentFromFile(file);
        extractedDocs.push(extracted);
      } catch (err) {
        errors.push(`${file.name}: ${err instanceof Error ? err.message : "Extraction failed."}`);
      }
    }
    if (extractedDocs.length > 0) {
      dispatch({ type: "APPEND_DOCUMENTS", documents: extractedDocs });
    }
    setFileErrors(errors);
    setExtractingFiles(false);
  }

  async function handleAgentFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setUploadingAgent(true);
    setAgentError(null);
    try {
      const uploaded = await uploadAgent(file);
      dispatch({
        type: "SET_AGENT",
        agentId: uploaded.agent_id,
        filename: uploaded.filename,
      });
    } catch (err) {
      setAgentError(err);
    } finally {
      setUploadingAgent(false);
    }
  }

  async function executeSubmit() {
    setShowValidation(true);
    setSubmitError(null);
    setResumingError(null);
    if (hasValidationErrors(validation)) {
      return;
    }
    setSubmitting(true);
    try {
      const started = await startTrial({
        query: state.query.trim(),
        documents: state.documents.map((doc) => ({
          title: doc.title.trim(),
          content: doc.content.trim(),
        })),
        agent_id: state.agentId ?? undefined,
        runs: state.runs,
      });
      syncTrialQueryParam(started.id);
      dispatch({ type: "START_RUNNING", trial: started, startedAtMs: Date.now() });
      const lastId =
        started.events && started.events.length > 0
          ? started.events[started.events.length - 1].event_id
          : 0;
      attachStream(started.id, lastId);
    } catch (err) {
      setSubmitError(err);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await executeSubmit();
  }

  async function handleCancel() {
    if (!state.activeTrialId) return;
    dispatch({ type: "SET_CANCELLING", cancelling: true });
    unsubscribeRef.current?.();
    try {
      const cancelled = await cancelTrial(state.activeTrialId);
      dispatch({
        type: "RUN_FAILED",
        stage: cancelled.failed_stage,
        summary: cancelled.error_summary || "Trial cancelled and active sandbox cleaned up.",
        detail: cancelled.error_detail ?? undefined,
        cancelled: true,
      });
    } catch (err) {
      dispatch({
        type: "RUN_FAILED",
        stage: state.activeStage,
        summary:
          err instanceof AppApiError
            ? err.message
            : "Cancellation request encountered an error.",
        detail: err instanceof AppApiError ? err.details : undefined,
        cancelled: true,
      });
    }
  }

  function handleBackToForm() {
    unsubscribeRef.current?.();
    syncTrialQueryParam(null);
    dispatch({ type: "BACK_TO_FORM" });
  }

  function handleRunAnother() {
    unsubscribeRef.current?.();
    syncTrialQueryParam(null);
    setShowValidation(false);
    setSubmitError(null);
    setFileErrors([]);
    dispatch({ type: "RESET_ALL" });
  }

  return (
    <section className="engine-page">
      <div className="page-top-bar">
        <div>
          <div className="section-label">Engine / 01</div>
          <h1>Content integrity engine</h1>
          <p className="page-intro">
            Submit a query and evidence documents to test RAG retrieval filtering, prompt-injection detection, and judge grounding.
          </p>
        </div>
        <div className="actions">
          <a
            href="/content-integrity/history"
            className="button secondary"
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              onNavigate("/content-integrity/history");
            }}
          >
            <Icon name="history" /> View history
          </a>
        </div>
      </div>

      {resumingError ? <ErrorBanner error={resumingError} title="Could not resume trial" /> : null}

      <div key={state.phase} className="phase-transition">
        {state.phase === "idle" && (
          <article className="workspace-card run-trial-card">
            <div className="card-header-row">
              <div>
                <h2 ref={idleHeadingRef} tabIndex={-1}>
                  Run Trial
                </h2>
                <p className="muted-copy">
                  Configure an optional custom Python agent, query, and up to {MAX_DOCUMENTS} evidence documents.
                </p>
              </div>
              <div className="sample-menu-wrap">
                <button
                  type="button"
                  className="button secondary"
                  aria-expanded={sampleMenuOpen}
                  aria-haspopup="menu"
                  onClick={() => setSampleMenuOpen((open) => !open)}
                >
                  <Icon name="layers" /> Load sample
                </button>
                {sampleMenuOpen && (
                  <div className="sample-menu" role="menu">
                    {SAMPLE_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        role="menuitem"
                        className="sample-menu-item"
                        onClick={() => {
                          dispatch({ type: "LOAD_SAMPLE", presetId: preset.id });
                          setSampleMenuOpen(false);
                          setShowValidation(false);
                          setFileErrors([]);
                          setSubmitError(null);
                        }}
                      >
                        <strong>{preset.id === "clean" ? "Clean sample" : "Injected sample"}</strong>
                        <span>{preset.label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {submitError ? <ErrorBanner error={submitError} /> : null}

            <form onSubmit={handleSubmit} noValidate className="trial-form">
              <div className="form-group">
                <div className="field-label-row">
                  <span className="field-label">Target agent (optional)</span>
                  {state.agentId && (
                    <button
                      type="button"
                      className="text-action-btn"
                      onClick={() => dispatch({ type: "SET_AGENT", agentId: null, filename: null })}
                    >
                      Use default
                    </button>
                  )}
                </div>

                {state.agentId ? (
                  <div className="agent-selected-box">
                    <div>
                      <strong>Custom Python agent</strong>
                      <p className="mono-text muted-small">
                        {state.agentFilename} · ID {state.agentId}
                      </p>
                    </div>
                    <span className="chip chip-info">Runs in Daytona sandbox</span>
                  </div>
                ) : (
                  <div className="agent-default-row">
                    <span className="chip chip-clean">Using default TargetAgent</span>
                    <label className="button secondary upload-btn">
                      <Icon name="upload" />
                      {uploadingAgent ? "Uploading..." : "Upload custom .py agent"}
                      <input
                        type="file"
                        accept=".py"
                        className="sr-only"
                        disabled={uploadingAgent || submitting}
                        onChange={handleAgentFile}
                      />
                    </label>
                  </div>
                )}
                {agentError ? <ErrorBanner error={agentError} title="Agent upload failed" /> : null}
              </div>

              <div className="form-group">
                <label htmlFor="ci-query" className="field-label">
                  Query
                </label>
                <textarea
                  id="ci-query"
                  className="text-input textarea-input"
                  rows={3}
                  placeholder="Ask a question about the evidence documents..."
                  value={state.query}
                  onChange={(event) => dispatch({ type: "SET_QUERY", query: event.target.value })}
                  aria-invalid={
                    (showValidation && Boolean(validation.query)) || serverFieldMap.has("query")
                  }
                />
                {((showValidation && validation.query) || serverFieldMap.get("query")) && (
                  <p className="field-error" role="alert">
                    {serverFieldMap.get("query") || validation.query}
                  </p>
                )}
              </div>

              <div className="form-group">
                <div className="field-label-row">
                  <span className="field-label">
                    Evidence documents ({state.documents.length}/{MAX_DOCUMENTS})
                  </span>
                  <button
                    type="button"
                    className="button secondary compact-btn"
                    disabled={state.documents.length >= MAX_DOCUMENTS || submitting}
                    onClick={() => dispatch({ type: "ADD_DOCUMENT" })}
                  >
                    <Icon name="plus" /> Add manually
                  </button>
                </div>

                <label
                  className={`dropzone ${isDragging ? "dropzone-active" : ""}`}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={(event) => {
                    event.preventDefault();
                    setIsDragging(false);
                    void processFiles(Array.from(event.dataTransfer.files));
                  }}
                >
                  <Icon name="upload" />
                  <span>
                    {extractingFiles
                      ? "Extracting document text..."
                      : "Choose or drag PDF, TXT, or MD files"}
                  </span>
                  <span className="muted-small">
                    Max {MAX_DOCUMENTS} documents · up to {MAX_DOCUMENT_CHARS.toLocaleString()} characters each
                  </span>
                  <input
                    type="file"
                    accept=".pdf,.txt,.md"
                    multiple
                    className="sr-only"
                    disabled={extractingFiles || state.documents.length >= MAX_DOCUMENTS || submitting}
                    onChange={(event) => {
                      const files = Array.from(event.target.files ?? []);
                      event.target.value = "";
                      void processFiles(files);
                    }}
                  />
                </label>

                {fileErrors.length > 0 && (
                  <div className="error-banner" role="alert">
                    {fileErrors.map((err) => (
                      <p key={err}>{err}</p>
                    ))}
                  </div>
                )}

                {((showValidation && validation.documents) || serverFieldMap.get("documents")) && (
                  <p className="field-error" role="alert">
                    {serverFieldMap.get("documents") || validation.documents}
                  </p>
                )}

                {state.documents.length > 0 && (
                  <div className="doc-editor-list">
                    {state.documents.map((doc, idx) => {
                      const docErr = validation.docErrors[doc.id];
                      const serverTitleErr = serverFieldMap.get(`documents.${idx}.title`);
                      const serverContentErr = serverFieldMap.get(`documents.${idx}.content`);
                      const tooLong = doc.content.length > MAX_DOCUMENT_CHARS;

                      return (
                        <div key={doc.id} className="doc-editor-item">
                          <div className="doc-editor-head">
                            <span className="mono-text muted-small">Document #{idx + 1}</span>
                            <button
                              type="button"
                              className="text-action-btn danger-text"
                              aria-label={`Remove document ${idx + 1}`}
                              onClick={() => dispatch({ type: "REMOVE_DOCUMENT", id: doc.id })}
                            >
                              <Icon name="trash" /> Remove
                            </button>
                          </div>

                          <label className="sr-only" htmlFor={`doc-title-${doc.id}`}>
                            Document {idx + 1} title
                          </label>
                          <input
                            id={`doc-title-${doc.id}`}
                            type="text"
                            className="text-input"
                            placeholder="Document title"
                            value={doc.title}
                            onChange={(event) =>
                              dispatch({
                                type: "UPDATE_DOCUMENT",
                                id: doc.id,
                                changes: { title: event.target.value },
                              })
                            }
                          />
                          {((showValidation && docErr?.title) || serverTitleErr) && (
                            <p className="field-error" role="alert">
                              {serverTitleErr || docErr?.title}
                            </p>
                          )}

                          <label className="sr-only" htmlFor={`doc-content-${doc.id}`}>
                            Document {idx + 1} content
                          </label>
                          <textarea
                            id={`doc-content-${doc.id}`}
                            className="text-input textarea-input mono-text"
                            rows={5}
                            placeholder="Paste or edit extracted document text..."
                            value={doc.content}
                            onChange={(event) =>
                              dispatch({
                                type: "UPDATE_DOCUMENT",
                                id: doc.id,
                                changes: { content: event.target.value },
                              })
                            }
                          />
                          <div className="doc-editor-footer">
                            <span
                              className={`mono-text char-counter ${tooLong ? "danger-text" : ""}`}
                            >
                              {doc.content.length.toLocaleString()} /{" "}
                              {MAX_DOCUMENT_CHARS.toLocaleString()} chars
                            </span>
                            {((showValidation && docErr?.content) || serverContentErr) && (
                              <span className="field-error" role="alert">
                                {serverContentErr || docErr?.content}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="form-submit-row">
                <button
                  type="submit"
                  className="button primary"
                  disabled={submitting || extractingFiles || uploadingAgent}
                >
                  {submitting ? "Submitting..." : "Submit trial"}
                  <Icon name="arrow" />
                </button>
              </div>
            </form>
          </article>
        )}

        {state.phase === "running" && (
          <StageProgressCard
            state={state}
            headingRef={runningHeadingRef}
            onCancel={() => void handleCancel()}
            onRetry={() => void executeSubmit()}
            onBack={handleBackToForm}
          />
        )}

        {state.phase === "result" && state.trialResult && (
          <TrialDetailView
            trial={state.trialResult}
            headingRef={resultHeadingRef}
            doneLabel="Done"
            onDone={() => dispatch({ type: "GO_SUMMARY" })}
          />
        )}

        {state.phase === "summary" && state.trialResult && (
          <TrialSummaryView
            trial={state.trialResult}
            machineState={state}
            headingRef={summaryHeadingRef}
            onOpenDetail={() => dispatch({ type: "GO_RESULT" })}
            onRunAnother={handleRunAnother}
            onViewHistory={() => onNavigate("/content-integrity/history")}
          />
        )}
      </div>
    </section>
  );
}
