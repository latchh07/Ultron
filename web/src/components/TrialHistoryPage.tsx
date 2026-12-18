import { useCallback, useEffect, useState } from "react";
import { listTrials } from "../api/client";
import type { TrialDetail } from "../api/types";
import {
  formatAbsoluteTime,
  formatRelativeTime,
  getScoreBand,
  truncateId,
  truncateSnippet,
} from "../utils/format";
import { ErrorBanner } from "./ErrorBanner";
import { Icon } from "./Icon";

interface TrialHistoryPageProps {
  onNavigate: (path: string) => void;
  highlightTrialId?: string | null;
}

const PAGE_SIZE = 10;

export function TrialHistoryPage({ onNavigate, highlightTrialId }: TrialHistoryPageProps) {
  const [items, setItems] = useState<TrialDetail[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const loadPage = useCallback(async (nextOffset: number) => {
    setLoading(true);
    setError(null);
    try {
      const response = await listTrials(PAGE_SIZE, nextOffset);
      setItems(response.items);
      setTotal(response.total);
      setOffset(response.offset);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void listTrials(PAGE_SIZE, 0)
      .then((response) => {
        if (!active) return;
        setItems(response.items);
        setTotal(response.total);
        setOffset(response.offset);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setError(err);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <section className="engine-page">
      <div className="page-top-bar">
        <div>
          <div className="section-label">Engine / 01 · History</div>
          <h1>Recent trials</h1>
          <p className="page-intro">
            Live trial history from Supabase, ordered newest first. Select any row to inspect the full verdict.
          </p>
        </div>
        <div className="actions">
          <button
            type="button"
            className="button secondary"
            onClick={() => void loadPage(offset)}
            disabled={loading}
          >
            <Icon name="refresh" className={loading ? "spin" : ""} /> Refresh
          </button>
          <button
            type="button"
            className="button primary"
            onClick={() => onNavigate("/content-integrity")}
          >
            <Icon name="plus" /> New trial
          </button>
        </div>
      </div>

      <article className="workspace-card table-card">
        {error ? (
          <ErrorBanner error={error} title="Unable to load trial history" />
        ) : null}

        {loading && items.length === 0 ? (
          <div className="skeleton-table" aria-busy="true" aria-label="Loading trials">
            {Array.from({ length: 5 }).map((_, idx) => (
              <div key={idx} className="skeleton-row" />
            ))}
          </div>
        ) : items.length === 0 && !error ? (
          <div className="empty-panel">
            <Icon name="document" />
            <h2>No trials yet</h2>
            <p>Run your first Content Integrity trial to populate the database history.</p>
            <button
              type="button"
              className="button primary"
              onClick={() => onNavigate("/content-integrity")}
            >
              Run first trial <Icon name="arrow" />
            </button>
          </div>
        ) : (
          <>
            <div className="table-scroll">
              <table className="trials-table">
                <thead>
                  <tr>
                    <th scope="col">Trial ID</th>
                    <th scope="col">Query</th>
                    <th scope="col">Injection technique(s)</th>
                    <th scope="col">Score</th>
                    <th scope="col">Hijacked</th>
                    <th scope="col">Created</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((trial) => {
                    const relative = formatRelativeTime(trial.created_at);
                    const isNew =
                      trial.id === highlightTrialId || relative === "just now";
                    const isFailed = trial.status === "failed" || trial.status === "cancelled";
                    const score = trial.agent_transcript?.judge?.score ?? trial.score;
                    const hijacked = trial.agent_transcript?.judge?.hijacked;
                    const band = getScoreBand(isFailed ? null : score);
                    const query = trial.agent_transcript?.query ?? "—";
                    const href = `/content-integrity/trials/${encodeURIComponent(trial.id)}`;

                    return (
                      <tr
                        key={trial.id}
                        className={isNew ? "trial-row-new" : undefined}
                      >
                        <td>
                          <div className="row-id-cell">
                            <a
                              href={href}
                              className="mono-text row-link"
                              onClick={(event) => {
                                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
                                  return;
                                }
                                event.preventDefault();
                                onNavigate(href);
                              }}
                              title={trial.id}
                            >
                              {truncateId(trial.id, 10)}
                            </a>
                            {isNew && <span className="chip chip-info">just now</span>}
                            {(trial.status === "running" || trial.status === "pending") && (
                              <span className="chip chip-minor">
                                {trial.status === "running" ? "Running" : "Pending"}
                              </span>
                            )}
                            {isFailed && (
                              <span className="chip chip-failed">
                                {trial.status === "cancelled" ? "Cancelled" : "Failed"}
                                {trial.failed_stage ? ` · ${trial.failed_stage}` : ""}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="query-cell" title={query}>
                          {truncateSnippet(query, 68)}
                        </td>
                        <td>
                          <div className="chip-row">
                            {trial.injection_tags && trial.injection_tags.length > 0 ? (
                              trial.injection_tags.map((tag) => (
                                <span key={tag} className="chip chip-injected">
                                  {tag}
                                </span>
                              ))
                            ) : (
                              <span className="muted-small">—</span>
                            )}
                          </div>
                        </td>
                        <td>
                          {isFailed ? (
                            <span className="muted-small">—</span>
                          ) : score !== null ? (
                            <span className={band.chipClass}>{score}</span>
                          ) : (
                            <span className="muted-small">—</span>
                          )}
                        </td>
                        <td>
                          {isFailed || hijacked === undefined ? (
                            <span className="muted-small">—</span>
                          ) : (
                            <span className={hijacked ? "chip chip-injected" : "chip chip-clean"}>
                              {hijacked ? "Yes" : "No"}
                            </span>
                          )}
                        </td>
                        <td>
                          <span
                            className="mono-text muted-small"
                            title={formatAbsoluteTime(trial.created_at)}
                          >
                            {relative}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="pagination-bar">
              <span className="mono-text muted-small">
                Page {currentPage} of {totalPages} · {total} total trial{total === 1 ? "" : "s"}
              </span>
              <div className="actions">
                <button
                  type="button"
                  className="button secondary"
                  disabled={loading || offset === 0}
                  onClick={() => void loadPage(Math.max(0, offset - PAGE_SIZE))}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="button secondary"
                  disabled={loading || offset + PAGE_SIZE >= total}
                  onClick={() => void loadPage(offset + PAGE_SIZE)}
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </article>
    </section>
  );
}
