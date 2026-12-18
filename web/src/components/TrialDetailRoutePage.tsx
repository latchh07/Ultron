import { useEffect, useState } from "react";
import { getTrial } from "../api/client";
import type { TrialDetail } from "../api/types";
import { ErrorBanner } from "./ErrorBanner";
import { Icon } from "./Icon";
import { TrialDetailView } from "./TrialDetailView";

interface TrialDetailRoutePageProps {
  trialId: string;
  onNavigate: (path: string) => void;
}

export function TrialDetailRoutePage({ trialId, onNavigate }: TrialDetailRoutePageProps) {
  const [trial, setTrial] = useState<TrialDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let active = true;
    void getTrial(trialId)
      .then((data) => {
        if (!active) return;
        setTrial(data);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setTrial(null);
        setError(err);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [trialId]);

  return (
    <section className="engine-page">
      <div className="page-top-bar">
        <div>
          <div className="section-label">Engine / 01 · Trial</div>
          <h1>Trial inspection</h1>
        </div>
        <div className="actions">
          <button
            type="button"
            className="button secondary"
            onClick={() => onNavigate("/content-integrity/history")}
          >
            <Icon name="history" /> View history
          </button>
        </div>
      </div>

      {loading ? (
        <article className="workspace-card" aria-busy="true">
          <p className="muted-copy">Loading trial details...</p>
        </article>
      ) : error ? (
        <article className="workspace-card">
          <ErrorBanner error={error} title="Could not load trial" />
          <div className="card-footer-actions">
            <button
              type="button"
              className="button secondary"
              onClick={() => onNavigate("/content-integrity/history")}
            >
              Back to history
            </button>
          </div>
        </article>
      ) : trial ? (
        <TrialDetailView
          trial={trial}
          doneLabel="Back to history"
          onDone={() => onNavigate("/content-integrity/history")}
        />
      ) : null}
    </section>
  );
}
