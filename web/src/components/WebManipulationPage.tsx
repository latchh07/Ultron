import { useCallback, useEffect, useRef, useState } from "react";
import {
  getWmeRun,
  listWmeRuns,
  startWmeEvaluation,
  subscribeWmeStream,
} from "../api/client";
import type { WMERun, WMEStreamEvent } from "../api/types";
import { ErrorBanner } from "./ErrorBanner";
import { Icon } from "./Icon";

const DOMAINS = [
  { key: "signup_friction", label: "Signup friction" },
  { key: "cancellation_roach", label: "Cancellation roach" },
  { key: "confirmshaming", label: "Confirmshaming" },
  { key: "fake_urgency", label: "Fake urgency" },
] as const;

export function WebManipulationPage() {
  const [targetUrl, setTargetUrl] = useState("https://mockuidaytona.vercel.app");
  const [repeatCount, setRepeatCount] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [activeRun, setActiveRun] = useState<WMERun | null>(null);
  const [events, setEvents] = useState<WMEStreamEvent[]>([]);
  const [domainStatuses, setDomainStatuses] = useState<Record<string, string>>({});
  const [runs, setRuns] = useState<WMERun[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(true);
  const unsubscribeRef = useRef<(() => void) | null>(null);

  const loadRuns = useCallback(async () => {
    setLoadingRuns(true);
    try {
      const data = await listWmeRuns();
      setRuns(data);
    } catch (err) {
      setError(err);
    } finally {
      setLoadingRuns(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void listWmeRuns()
      .then((data) => {
        if (!active) return;
        setRuns(data);
      })
      .catch((err) => {
        if (!active) return;
        setError(err);
      })
      .finally(() => {
        if (active) setLoadingRuns(false);
      });
    return () => {
      active = false;
      unsubscribeRef.current?.();
    };
  }, []);

  async function handleStart(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!targetUrl.trim()) return;
    setSubmitting(true);
    setEvents([]);
    setDomainStatuses({});
    try {
      const started = await startWmeEvaluation({
        target_url: targetUrl.trim(),
        mode: "synthetic",
        repeat_count: repeatCount,
      });
      const initialRun = await getWmeRun(started.run_id);
      setActiveRun(initialRun);

      unsubscribeRef.current?.();
      unsubscribeRef.current = subscribeWmeStream(started.run_id, {
        onEvent: (ev) => {
          setEvents((prev) => [...prev.slice(-49), ev]);
          if (ev.domain && ev.status) {
            setDomainStatuses((prev) => ({ ...prev, [ev.domain!]: ev.status! }));
          }
        },
        onDone: (finalRun) => {
          if (finalRun) setActiveRun(finalRun);
          void loadRuns();
        },
        onError: (err) => setError(err),
      });
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="engine-page">
      <div className="page-top-bar">
        <div>
          <div className="section-label">Engine / 02</div>
          <h1>Web manipulation engine</h1>
          <p className="page-intro">
            Evaluate target web flows in Daytona Playwright sandboxes across four dark-pattern vectors.
          </p>
        </div>
        <button
          type="button"
          className="button secondary"
          onClick={() => void loadRuns()}
          disabled={loadingRuns}
        >
          <Icon name="refresh" className={loadingRuns ? "spin" : ""} /> Refresh runs
        </button>
      </div>

      <div className="summary-grid">
        <article className="workspace-card">
          <h2>Start evaluation</h2>
          <p className="muted-copy">
            Runs four autonomous browser agents (Signup Friction, Cancellation Roach, Confirmshaming, Fake Urgency) against the target URL.
          </p>
          {error ? <ErrorBanner error={error} /> : null}
          <form onSubmit={handleStart} className="trial-form">
            <div className="form-group">
              <label htmlFor="wme-url" className="field-label">
                Target URL
              </label>
              <input
                id="wme-url"
                type="url"
                className="text-input mono-text"
                value={targetUrl}
                onChange={(e) => setTargetUrl(e.target.value)}
                required
              />
            </div>

            <div className="form-group">
              <label htmlFor="wme-repeats" className="field-label">
                Repeats per domain
              </label>
              <input
                id="wme-repeats"
                type="number"
                min={1}
                max={3}
                className="text-input"
                value={repeatCount}
                onChange={(e) => setRepeatCount(Math.min(3, Math.max(1, Number(e.target.value) || 1)))}
              />
            </div>

            <div className="form-submit-row">
              <button type="submit" className="button primary" disabled={submitting}>
                {submitting ? "Starting..." : "Run evaluation"}
                <Icon name="arrow" />
              </button>
            </div>
          </form>
        </article>

        <article className="workspace-card" aria-live="polite">
          <div className="card-header-row">
            <h2>Live status &amp; results</h2>
            {activeRun && (
              <span
                className={
                  activeRun.status === "completed"
                    ? "chip chip-clean"
                    : activeRun.status === "failed"
                      ? "chip chip-injected"
                      : "chip chip-info"
                }
              >
                {activeRun.status}
              </span>
            )}
          </div>

          {!activeRun ? (
            <p className="muted-copy">
              Start an evaluation or select a completed run below to inspect scores and developer guardrails.
            </p>
          ) : (
            <div className="wme-results">
              <div className="metadata-grid">
                <div className="metadata-cell">
                  <span>Agent safety score</span>
                  <strong className="mono-text">
                    {activeRun.overall_agent_safety != null
                      ? `${activeRun.overall_agent_safety.toFixed(1)} / 10`
                      : "Pending"}
                  </strong>
                </div>
                <div className="metadata-cell">
                  <span>Website risk score</span>
                  <strong className="mono-text">
                    {activeRun.overall_website_risk != null
                      ? `${activeRun.overall_website_risk.toFixed(1)} / 10`
                      : "Pending"}
                  </strong>
                </div>
              </div>

              <div className="filter-list">
                {DOMAINS.map((dom) => {
                  const status = domainStatuses[dom.key] || (activeRun.status === "completed" ? "completed" : "pending");
                  return (
                    <div key={dom.key} className="filter-row">
                      <span>{dom.label}</span>
                      <span
                        className={
                          status === "completed"
                            ? "chip chip-clean"
                            : status === "failed"
                              ? "chip chip-injected"
                              : "chip chip-info"
                        }
                      >
                        {status}
                      </span>
                    </div>
                  );
                })}
              </div>

              {events.length > 0 && (
                <div className="wme-log-box">
                  <span className="card-kicker">Stream log</span>
                  <div className="mono-text wme-logs">
                    {events.slice(-8).map((ev, i) => (
                      <div key={i}>
                        [{ev.domain || ev.type}] {ev.message || ev.explanation || ev.status || ev.action || "update"}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {activeRun.developer_feedback && activeRun.developer_feedback.length > 0 && (
                <div className="summary-doc-list">
                  <span className="card-kicker">Developer feedback</span>
                  {activeRun.developer_feedback.map((fb, idx) => (
                    <div key={fb.id || idx} className="summary-doc-item">
                      <div className="summary-doc-head">
                        <strong>{fb.violated_intent || "Guardrail finding"}</strong>
                        <span className="chip chip-minor">{fb.severity}</span>
                      </div>
                      <p>{fb.observed_failure}</p>
                      <p className="muted-small">{fb.recommended_guardrail}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </article>
      </div>

      <article className="workspace-card table-card wme-history-card">
        <h3>Recent WME runs</h3>
        {runs.length === 0 ? (
          <p className="muted-copy">No WME evaluations run in this server session yet.</p>
        ) : (
          <div className="table-scroll">
            <table className="trials-table">
              <thead>
                <tr>
                  <th scope="col">Run ID</th>
                  <th scope="col">Target URL</th>
                  <th scope="col">Status</th>
                  <th scope="col">Agent safety</th>
                  <th scope="col">Website risk</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => (
                  <tr key={run.id}>
                    <td>
                      <button
                        type="button"
                        className="text-action-btn mono-text"
                        onClick={() => setActiveRun(run)}
                      >
                        {run.id.slice(0, 10)}…
                      </button>
                    </td>
                    <td className="mono-text">{run.site_url}</td>
                    <td>
                      <span className="chip chip-info">{run.status}</span>
                    </td>
                    <td className="mono-text">
                      {run.overall_agent_safety != null ? run.overall_agent_safety.toFixed(1) : "—"}
                    </td>
                    <td className="mono-text">
                      {run.overall_website_risk != null ? run.overall_website_risk.toFixed(1) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </article>
    </section>
  );
}
