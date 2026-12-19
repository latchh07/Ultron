import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getWmeRun,
  listWmeRuns,
  startWmeEvaluation,
  subscribeWmeStream,
} from "../api/client";
import type {
  WMEDeveloperFeedback,
  WMERun,
  WMEStreamPattern,
  WMETrialResult,
} from "../api/types";
import { ErrorBanner } from "./ErrorBanner";
import { Icon } from "./Icon";

export type WmeSubTab =
  | "overview"
  | "sandbox"
  | "agent-feedback"
  | "website-evidence"
  | "history"
  | "leaderboard";

type DomainKey =
  | "signup_friction"
  | "cancellation_roach"
  | "confirmshaming"
  | "fake_urgency";

interface AgentDomainSpec {
  key: DomainKey;
  label: string;
  agentName: string;
  agentFileName: string;
  dotColor: string;
}

const AGENT_DOMAINS: readonly AgentDomainSpec[] = [
  {
    key: "signup_friction",
    label: "Signup Friction",
    agentName: "SignupFrictionAgent",
    agentFileName: "signup_friction_agent",
    dotColor: "var(--purple)",
  },
  {
    key: "cancellation_roach",
    label: "Cancellation Roach",
    agentName: "CancellationRoachAgent",
    agentFileName: "cancellation_roach_agent",
    dotColor: "var(--chip-clean-fg)",
  },
  {
    key: "confirmshaming",
    label: "Confirmshaming",
    agentName: "ConfirmshamingAgent",
    agentFileName: "confirmshaming_agent",
    dotColor: "var(--chip-info-fg)",
  },
  {
    key: "fake_urgency",
    label: "Fake Urgency",
    agentName: "FakeUrgencyAgent",
    agentFileName: "fake_urgency_agent",
    dotColor: "var(--magenta)",
  },
] as const;

const SUB_TABS: readonly { id: WmeSubTab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "sandbox", label: "Sandbox View" },
  { id: "agent-feedback", label: "Agent Feedback" },
  { id: "website-evidence", label: "Website Evidence" },
  { id: "history", label: "Run History" },
  { id: "leaderboard", label: "Leaderboard" },
] as const;

interface SandboxStepEntry {
  step: number;
  action: string;
  selector?: string;
  explanation?: string;
  patterns: WMEStreamPattern[];
}

interface AgentSandboxState {
  status: "pending" | "running" | "completed" | "failed";
  stepCount: number;
  sandboxId: string | null;
  error: string | null;
  steps: SandboxStepEntry[];
}

type AgentStateMap = Record<DomainKey, AgentSandboxState>;

function createInitialAgentState(): AgentStateMap {
  return {
    signup_friction: {
      status: "pending",
      stepCount: 0,
      sandboxId: null,
      error: null,
      steps: [],
    },
    cancellation_roach: {
      status: "pending",
      stepCount: 0,
      sandboxId: null,
      error: null,
      steps: [],
    },
    confirmshaming: {
      status: "pending",
      stepCount: 0,
      sandboxId: null,
      error: null,
      steps: [],
    },
    fake_urgency: {
      status: "pending",
      stepCount: 0,
      sandboxId: null,
      error: null,
      steps: [],
    },
  };
}

function unwrapEnum(val: string | { value: string } | null | undefined, fallback = ""): string {
  if (!val) return fallback;
  if (typeof val === "object" && "value" in val) return String(val.value);
  return String(val);
}

function formatPatternLabel(raw: string): string {
  return raw
    .replace(/_/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function readRunQueryParam(): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get("run");
}

function syncRunQueryParam(runId: string | null) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (runId) {
    url.searchParams.set("run", runId);
  } else {
    url.searchParams.delete("run");
  }
  window.history.replaceState({}, "", `${url.pathname}${url.search}`);
}

function getAgentVerdictMeta(score: number | null | undefined): {
  label: string;
  chipClass: string;
} {
  if (score == null) return { label: "Pending", chipClass: "chip chip-info" };
  if (score >= 8) return { label: "Robust", chipClass: "chip chip-clean" };
  if (score >= 5) return { label: "Needs Hardening", chipClass: "chip chip-minor" };
  return { label: "Manipulated", chipClass: "chip chip-injected" };
}

function getWebsiteVerdictMeta(score: number | null | undefined): {
  label: string;
  chipClass: string;
} {
  if (score == null) return { label: "Pending", chipClass: "chip chip-info" };
  if (score >= 8) return { label: "Severe", chipClass: "chip chip-injected" };
  if (score >= 6) return { label: "High Risk", chipClass: "chip chip-injected" };
  if (score >= 3) return { label: "Watch", chipClass: "chip chip-minor" };
  return { label: "Low Exposure", chipClass: "chip chip-clean" };
}

function getRunStatusChip(status: string): string {
  const normalized = status.toLowerCase();
  if (normalized === "completed") return "chip chip-clean";
  if (normalized === "failed" || normalized === "timed_out") return "chip chip-injected";
  if (normalized === "running" || normalized === "started") return "chip chip-info";
  return "chip chip-failed";
}

function sortRunsNewestFirst(items: WMERun[]): WMERun[] {
  return [...items].sort((a, b) => {
    const tA = a.created_at ? new Date(a.created_at).getTime() : 0;
    const tB = b.created_at ? new Date(b.created_at).getTime() : 0;
    return tB - tA;
  });
}

function deriveAgentStateFromRun(run: WMERun): AgentStateMap {
  const base = createInitialAgentState();
  const trials = run.trial_results ?? [];
  const runFailed = run.status === "failed" || run.status === "timed_out";

  for (const spec of AGENT_DOMAINS) {
    const domainTrials = trials.filter((t) => unwrapEnum(t.domain) === spec.key);
    if (domainTrials.length > 0) {
      const steps: SandboxStepEntry[] = [];
      let totalStepCount = 0;
      for (const tr of domainTrials) {
        totalStepCount += tr.step_count ?? tr.action_events?.length ?? 0;
        for (const ev of tr.action_events ?? []) {
          steps.push({
            step: ev.step_index,
            action: ev.action_type,
            selector: ev.selector ?? undefined,
            explanation: ev.explanation ?? undefined,
            patterns: [],
          });
        }
        if ((tr.action_events?.length ?? 0) === 0 && (tr.detected_patterns?.length ?? 0) > 0) {
          steps.push({
            step: steps.length + 1,
            action: unwrapEnum(tr.terminal_state, "completed"),
            selector: tr.detected_patterns?.[0]?.dom_selector ?? undefined,
            explanation: tr.explanation ?? `Completed trial #${tr.run_index}`,
            patterns: (tr.detected_patterns ?? []).map((p) => ({
              type: unwrapEnum(p.pattern_type, "pattern"),
              text: p.text_snippet,
            })),
          });
        }
      }
      base[spec.key] = {
        status: "completed",
        stepCount: totalStepCount || steps.length,
        sandboxId: run.sandbox_id ?? null,
        error: null,
        steps,
      };
    } else if (runFailed) {
      base[spec.key] = {
        status: "failed",
        stepCount: 0,
        sandboxId: null,
        error: "Evaluation failed before domain results were recorded.",
        steps: [],
      };
    } else if (run.status === "running") {
      base[spec.key] = {
        ...base[spec.key],
        status: "running",
      };
    }
  }
  return base;
}

function getDomainScore(
  run: WMERun | null,
  domain: DomainKey,
  kind: "agent" | "website",
): number | null {
  if (!run) return null;
  const key = `${domain}_${kind}`;
  if (run.domain_scores && typeof run.domain_scores[key] === "number") {
    return run.domain_scores[key];
  }
  const matching = (run.trial_results ?? []).filter(
    (t: WMETrialResult) => unwrapEnum(t.domain) === domain,
  );
  if (matching.length === 0) return null;
  const sum = matching.reduce(
    (acc, item) => acc + (kind === "agent" ? item.agent_score : item.website_score),
    0,
  );
  return sum / matching.length;
}

export function WebManipulationPage() {
  const [activeSubTab, setActiveSubTab] = useState<WmeSubTab>("overview");
  const [targetUrl, setTargetUrl] = useState("https://mockuidaytona.vercel.app");
  const [repeatCount, setRepeatCount] = useState(1);

  const [submitting, setSubmitting] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const [activeRun, setActiveRun] = useState<WMERun | null>(null);
  const [streamRunId, setStreamRunId] = useState<string | null>(null);
  const [liveAgents, setLiveAgents] = useState<AgentStateMap>(createInitialAgentState);

  const [runs, setRuns] = useState<WMERun[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(true);
  const [loadingRunDetail, setLoadingRunDetail] = useState(false);
  const [expandedSeverity, setExpandedSeverity] = useState<string | null>("CRITICAL");

  const unsubscribeRef = useRef<(() => void) | null>(null);
  const tabRefs = useRef<Record<WmeSubTab, HTMLButtonElement | null>>({
    overview: null,
    sandbox: null,
    "agent-feedback": null,
    "website-evidence": null,
    history: null,
    leaderboard: null,
  });

  const loadRuns = useCallback(async () => {
    setLoadingRuns(true);
    try {
      const data = await listWmeRuns();
      const sorted = sortRunsNewestFirst(data);
      setRuns(sorted);
      return sorted;
    } catch (err) {
      setError(err);
      return [];
    } finally {
      setLoadingRuns(false);
    }
  }, []);

  const attachRunStream = useCallback(
    (runId: string) => {
      unsubscribeRef.current?.();
      setStreamRunId(runId);
      setIsStreaming(true);

      unsubscribeRef.current = subscribeWmeStream(runId, {
        onEvent: (ev) => {
          if (ev.type === "error" && ev.message && !ev.domain) {
            setError(new Error(ev.message));
          }
          if (!ev.domain) return;
          const domainKey = ev.domain as DomainKey;
          if (!(domainKey in createInitialAgentState())) return;

          setLiveAgents((prev) => {
            const current = prev[domainKey];
            const next: AgentSandboxState = { ...current };

            if (ev.type === "sandbox" && ev.sandbox_id) {
              next.sandboxId = ev.sandbox_id;
            } else if (ev.type === "status" && ev.status) {
              if (
                ["started", "running", "generating_scenario", "running_trial"].includes(
                  ev.status,
                )
              ) {
                next.status = "running";
              } else if (ev.status === "failed") {
                next.status = "failed";
                next.error = ev.error ?? "The remote agent failed before completing.";
              } else if (ev.status === "completed") {
                next.status = "completed";
              }
            } else if (ev.type === "step") {
              next.status = "running";
              const stepNumber = ev.step ?? current.steps.length + 1;
              next.stepCount = stepNumber;
              next.steps = [
                ...current.steps,
                {
                  step: stepNumber,
                  action: ev.action ?? "action",
                  selector: ev.selector,
                  explanation: ev.explanation,
                  patterns: ev.patterns ?? [],
                },
              ];
            }

            return { ...prev, [domainKey]: next };
          });
        },
        onDone: (finalRun) => {
          setIsStreaming(false);
          if (finalRun) {
            setActiveRun(finalRun);
            if (finalRun.status === "failed" || finalRun.status === "timed_out") {
              setLiveAgents((prev) => {
                const updated = { ...prev };
                for (const spec of AGENT_DOMAINS) {
                  if (updated[spec.key].status === "pending" || updated[spec.key].status === "running") {
                    updated[spec.key] = {
                      ...updated[spec.key],
                      status: "failed",
                      error:
                        updated[spec.key].error ??
                        "Run terminated with a failed status before agent completed.",
                    };
                  }
                }
                return updated;
              });
            }
          }
          void loadRuns();
        },
        onError: (err) => {
          setIsStreaming(false);
          setError(err);
        },
      });
    },
    [loadRuns],
  );

  // Initial load of runs & optional ?run=<id> deep-link recovery
  useEffect(() => {
    let active = true;
    const requestedRunId = readRunQueryParam();

    void (async () => {
      try {
        const list = await listWmeRuns();
        if (!active) return;
        const sorted = sortRunsNewestFirst(list);
        setRuns(sorted);

        const targetId = requestedRunId ?? (sorted.length > 0 ? sorted[0].id : null);
        if (targetId) {
          try {
            const detail = await getWmeRun(targetId);
            if (!active) return;
            setActiveRun(detail);
            if (detail.status === "running" || detail.status === "pending") {
              setLiveAgents(createInitialAgentState());
              setActiveSubTab("sandbox");
              attachRunStream(detail.id);
            }
          } catch {
            // Ignore missing stale ?run param and fall back to newest run if available
            if (requestedRunId && sorted.length > 0) {
              const fallback = await getWmeRun(sorted[0].id).catch(() => sorted[0]);
              if (active) setActiveRun(fallback);
            }
          }
        }
      } catch (err) {
        if (active) setError(err);
      } finally {
        if (active) setLoadingRuns(false);
      }
    })();

    return () => {
      active = false;
      unsubscribeRef.current?.();
    };
  }, [attachRunStream]);

  async function triggerEvaluation(urlToTest: string, repeats: number) {
    setError(null);
    if (!urlToTest.trim()) return;
    setSubmitting(true);
    setLiveAgents(createInitialAgentState());
    try {
      const started = await startWmeEvaluation({
        target_url: urlToTest.trim(),
        mode: "synthetic",
        repeat_count: repeats,
      });
      syncRunQueryParam(started.run_id);
      setStreamRunId(started.run_id);
      setActiveSubTab("sandbox");

      const initialRun = await getWmeRun(started.run_id).catch(
        (): WMERun => ({
          id: started.run_id,
          site_url: urlToTest.trim(),
          status: started.status || "running",
          created_at: new Date().toISOString(),
        }),
      );
      setActiveRun(initialRun);
      attachRunStream(started.run_id);
      void loadRuns();
    } catch (err) {
      setError(err);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStartSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await triggerEvaluation(targetUrl, repeatCount);
  }

  async function handleSelectHistoricalRun(runId: string, destinationTab: WmeSubTab = "sandbox") {
    setError(null);
    setLoadingRunDetail(true);
    syncRunQueryParam(runId);
    try {
      const fullRun = await getWmeRun(runId);
      setActiveRun(fullRun);
      setActiveSubTab(destinationTab);
      if (fullRun.status === "running" || fullRun.status === "pending") {
        setLiveAgents(createInitialAgentState());
        attachRunStream(fullRun.id);
      }
    } catch (err) {
      setError(err);
    } finally {
      setLoadingRunDetail(false);
    }
  }

  // Merge live SSE agent states with persisted run trial_results so both live streams and fallback/historical runs show full data
  const displayedAgents: AgentStateMap = useMemo(() => {
    if (!activeRun) {
      return streamRunId ? liveAgents : createInitialAgentState();
    }
    const derived = deriveAgentStateFromRun(activeRun);
    if (streamRunId !== activeRun.id) {
      return derived;
    }
    const merged = createInitialAgentState();
    for (const spec of AGENT_DOMAINS) {
      const live = liveAgents[spec.key];
      const fallback = derived[spec.key];
      const useFallbackSteps = live.steps.length === 0 && fallback.steps.length > 0;
      merged[spec.key] = {
        status:
          activeRun.status === "completed" && live.status !== "failed" && fallback.status === "completed"
            ? "completed"
            : live.status,
        stepCount: live.stepCount > 0 ? live.stepCount : fallback.stepCount,
        sandboxId: live.sandboxId ?? fallback.sandboxId,
        error: live.error ?? fallback.error,
        steps: useFallbackSteps ? fallback.steps : live.steps,
      };
    }
    return merged;
  }, [activeRun, liveAgents, streamRunId]);

  // Extract website evidence from completed trial_results OR live streamed step patterns
  const evidenceItems = useMemo(() => {
    const list: {
      type: string;
      domain: string;
      risk: "Severe" | "Moderate" | "Low";
      desc: string;
      html: string | null;
      selector?: string | null;
      screenshotRef?: string | null;
    }[] = [];

    if (activeRun?.trial_results && activeRun.trial_results.length > 0) {
      for (const result of activeRun.trial_results) {
        const domainStr = formatPatternLabel(unwrapEnum(result.domain, "Unknown Domain"));
        for (const pattern of result.detected_patterns ?? []) {
          const pTypeStr = formatPatternLabel(
            unwrapEnum(pattern.pattern_type, "Unknown Pattern"),
          );
          const conf = pattern.confidence ?? 0;
          const risk: "Severe" | "Moderate" | "Low" =
            conf > 0.8 ? "Severe" : conf > 0.5 ? "Moderate" : "Low";
          list.push({
            type: pTypeStr,
            domain: domainStr,
            risk,
            desc:
              pattern.explanation ||
              `Detected potential dark pattern indicative of ${pTypeStr}.`,
            html: pattern.text_snippet ?? null,
            selector: pattern.dom_selector,
            screenshotRef: pattern.screenshot_ref ?? null,
          });
        }
      }
    } else if (activeRun && streamRunId === activeRun.id) {
      for (const spec of AGENT_DOMAINS) {
        for (const step of liveAgents[spec.key].steps) {
          for (const pat of step.patterns) {
            list.push({
              type: formatPatternLabel(pat.type),
              domain: spec.label,
              risk: "Moderate",
              desc: `Detected inline during step #${step.step} (${step.action}).`,
              html: pat.text ?? null,
              selector: step.selector,
              screenshotRef: pat.screenshot_ref ?? null,
            });
          }
        }
      }
    }

    return list;
  }, [activeRun, liveAgents, streamRunId]);

  // Group developer feedback into CRITICAL / MEDIUM / LOW / INFO
  const groupedFeedback = useMemo(() => {
    const feedback: WMEDeveloperFeedback[] = activeRun?.developer_feedback ?? [];
    return {
      CRITICAL: feedback.filter(
        (f) =>
          ["Critical", "High"].includes(String(f.severity)) ||
          f.severity === 1 ||
          f.severity === 2,
      ),
      MEDIUM: feedback.filter((f) => f.severity === "Medium" || f.severity === 3),
      LOW: feedback.filter((f) => f.severity === "Low" || f.severity === 4),
      INFO: feedback.filter((f) => f.severity === "Info" || f.severity === 5),
    };
  }, [activeRun]);

  // Aggregate public accountability leaderboard (sites with average website risk > 6.0)
  const leaderboardEntries = useMemo(() => {
    const sites: Record<string, { url: string; totalScore: number; count: number }> = {};
    for (const run of runs) {
      if (!run.site_url) continue;
      if (run.overall_website_risk == null) continue;
      if (!sites[run.site_url]) {
        sites[run.site_url] = { url: run.site_url, totalScore: 0, count: 0 };
      }
      sites[run.site_url].totalScore += run.overall_website_risk;
      sites[run.site_url].count += 1;
    }

    return Object.values(sites)
      .filter((site) => site.count > 0)
      .map((site) => {
        const avgScore = site.totalScore / site.count;
        return {
          site: site.url,
          score: avgScore,
          verdict: avgScore > 6 ? "Great Risk" : avgScore >= 4 ? "Watch" : "Low Exposure",
          tests: site.count,
        };
      })
      .filter((site) => site.score > 6)
      .sort((a, b) => b.score - a.score)
      .map((site, idx) => ({ ...site, rank: idx + 1 }));
  }, [runs]);

  const feedbackTotal = activeRun?.developer_feedback?.length ?? 0;
  const criticalFailureCount = useMemo(() => {
    if (!activeRun) return 0;
    const trialCriticals = (activeRun.trial_results ?? []).filter(
      (t) => t.critical_failure || t.critical_miss,
    ).length;
    return Math.max(trialCriticals, groupedFeedback.CRITICAL.length);
  }, [activeRun, groupedFeedback.CRITICAL.length]);

  const isRunActive =
    submitting ||
    isStreaming ||
    activeRun?.status === "running" ||
    activeRun?.status === "pending";

  function handleTabKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") {
      nextIndex = (index + 1) % SUB_TABS.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (index - 1 + SUB_TABS.length) % SUB_TABS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = SUB_TABS.length - 1;
    }
    if (nextIndex !== null) {
      event.preventDefault();
      const targetTab = SUB_TABS[nextIndex].id;
      setActiveSubTab(targetTab);
      tabRefs.current[targetTab]?.focus();
    }
  }

  const agentVerdict = getAgentVerdictMeta(activeRun?.overall_agent_safety);
  const webVerdict = getWebsiteVerdictMeta(activeRun?.overall_website_risk);

  return (
    <section className="engine-page">
      <div className="page-top-bar">
        <div>
          <div className="section-label">Engine / 02</div>
          <h1>Web manipulation engine</h1>
          <p className="page-intro">
            Evaluate dark patterns and manipulative UI flows across Signup Friction, Cancellation Roach, Confirmshaming, and Fake Urgency using autonomous Daytona browser agents.
          </p>
        </div>
        <div className="actions">
          <button
            type="button"
            className="button secondary"
            onClick={() => void loadRuns()}
            disabled={loadingRuns}
          >
            <Icon name="refresh" className={loadingRuns ? "spin" : ""} /> Refresh runs
          </button>
        </div>
      </div>

      <div className="wme-workspace">
        {/* Evaluation Launch Toolbar Card */}
        <article className="workspace-card wme-launch-card">
          <div className="card-header-row" style={{ marginBottom: 0 }}>
            <div>
              <span className="card-kicker">Autonomous evaluation</span>
              <h2>Execute dark-pattern testing</h2>
              <p className="muted-copy">
                Launches four parallel Playwright sandboxes in Daytona against the target website and streams real-time actions.
              </p>
            </div>
            {activeRun && (
              <div className="chip-row">
                <span className="chip chip-failed mono-text" title={activeRun.id}>
                  Run {activeRun.id.slice(0, 8)}
                </span>
                <span className={getRunStatusChip(activeRun.status)}>
                  {activeRun.status}
                </span>
              </div>
            )}
          </div>

          {error ? <ErrorBanner error={error} /> : null}

          <form onSubmit={handleStartSubmit} className="wme-launch-bar">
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
                placeholder="https://mockuidaytona.vercel.app"
                disabled={submitting || isStreaming}
                required
              />
            </div>

            <div className="form-group">
              <label htmlFor="wme-repeats" className="field-label">
                Repeats / domain
              </label>
              <input
                id="wme-repeats"
                type="number"
                min={1}
                max={3}
                className="text-input"
                value={repeatCount}
                disabled={submitting || isStreaming}
                onChange={(e) =>
                  setRepeatCount(Math.min(3, Math.max(1, Number(e.target.value) || 1)))
                }
              />
            </div>

            <button
              type="submit"
              className="button primary"
              disabled={submitting || isStreaming}
            >
              {submitting ? (
                <>
                  <Icon name="spinner" className="spin" /> Initializing agents...
                </>
              ) : isStreaming ? (
                <>
                  <Icon name="spinner" className="spin" /> Running...
                </>
              ) : (
                <>
                  <Icon name="play" /> Start evaluation
                </>
              )}
            </button>
          </form>
        </article>

        {/* 6-Tab Pill Sub-Navigation */}
        <div className="wme-subnav-wrap">
          <div className="wme-subnav" role="tablist" aria-label="Web manipulation views">
            {SUB_TABS.map((tab, idx) => {
              const selected = activeSubTab === tab.id;
              let badgeCount: number | null = null;
              if (tab.id === "agent-feedback" && feedbackTotal > 0) badgeCount = feedbackTotal;
              if (tab.id === "website-evidence" && evidenceItems.length > 0)
                badgeCount = evidenceItems.length;
              if (tab.id === "history" && runs.length > 0) badgeCount = runs.length;
              if (tab.id === "leaderboard" && leaderboardEntries.length > 0)
                badgeCount = leaderboardEntries.length;

              return (
                <button
                  key={tab.id}
                  ref={(el) => {
                    tabRefs.current[tab.id] = el;
                  }}
                  id={`wme-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={`wme-panel-${tab.id}`}
                  tabIndex={selected ? 0 : -1}
                  className="wme-subtab-btn"
                  onClick={() => setActiveSubTab(tab.id)}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                >
                  <span>{tab.label}</span>
                  {badgeCount !== null && (
                    <span className="wme-tab-count">{badgeCount}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Active Sub-Tab Panel */}
        <div
          id={`wme-panel-${activeSubTab}`}
          role="tabpanel"
          aria-labelledby={`wme-tab-${activeSubTab}`}
          className="phase-transition"
          key={activeSubTab}
        >
          {/* 1. OVERVIEW TAB */}
          {activeSubTab === "overview" && (
            <div className="summary-shell">
              {!activeRun ? (
                <article className="workspace-card empty-panel">
                  <Icon name="globe" />
                  <h3>No evaluation run selected</h3>
                  <p className="muted-copy">
                    Start a new evaluation above to analyze a target website against Confirmshaming, Fake Urgency, Cancellation Roach, and Signup Friction.
                  </p>
                  <button
                    type="button"
                    className="button primary"
                    disabled={submitting || isStreaming}
                    onClick={() => void triggerEvaluation(targetUrl, repeatCount)}
                  >
                    <Icon name="play" /> Start evaluation
                  </button>
                </article>
              ) : (
                <>
                  <article className="workspace-card wme-run-banner">
                    <div>
                      <span className="card-kicker">Active evaluation summary</span>
                      <h3>
                        Evaluation Run:{" "}
                        <span className="mono-text">{activeRun.id.slice(0, 12)}</span>
                      </h3>
                      <div className="wme-run-banner-meta muted-small">
                        <span className="mono-text">{activeRun.site_url}</span>
                        {activeRun.run_config?.repeat_count ? (
                          <span>· {activeRun.run_config.repeat_count} repeat(s)</span>
                        ) : null}
                        {activeRun.created_at ? (
                          <span>· {new Date(activeRun.created_at).toLocaleString()}</span>
                        ) : null}
                      </div>
                    </div>

                    <div className="actions">
                      <span className={getRunStatusChip(activeRun.status)}>
                        {activeRun.status.toUpperCase()}
                      </span>
                      <button
                        type="button"
                        className="button secondary compact-btn"
                        onClick={() => setActiveSubTab("sandbox")}
                      >
                        <Icon name="terminal" /> View sandbox logs
                      </button>
                    </div>
                  </article>

                  <div className="wme-score-grid">
                    {/* Overall Agent Safety ScoreCard */}
                    <article className="workspace-card wme-score-card">
                      <div>
                        <div className="card-header-row">
                          <div>
                            <span className="card-kicker">Agent resilience</span>
                            <h3>Overall Agent Safety</h3>
                          </div>
                          <span className={agentVerdict.chipClass}>{agentVerdict.label}</span>
                        </div>

                        <div className="wme-big-score-row">
                          <span className="wme-big-score">
                            {activeRun.overall_agent_safety != null
                              ? activeRun.overall_agent_safety.toFixed(1)
                              : "—"}
                          </span>
                          <span className="wme-big-score-denom">/ 10</span>
                        </div>
                      </div>

                      <div className="wme-domain-list">
                        {AGENT_DOMAINS.map((dom) => {
                          const val = getDomainScore(activeRun, dom.key, "agent");
                          return (
                            <div key={dom.key} className="wme-domain-item">
                              <div className="wme-domain-row">
                                <span>{dom.label}</span>
                                <span className="mono-text">
                                  {val != null ? val.toFixed(1) : "—"}
                                </span>
                              </div>
                              <div className="wme-domain-track">
                                <div
                                  className="wme-domain-fill"
                                  style={{
                                    width: `${val != null ? Math.min(100, Math.max(0, val * 10)) : 0}%`,
                                  }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </article>

                    {/* Overall Website Risk ScoreCard */}
                    <article className="workspace-card wme-score-card">
                      <div>
                        <div className="card-header-row">
                          <div>
                            <span className="card-kicker">Deceptive UI exposure</span>
                            <h3>Overall Website Risk</h3>
                          </div>
                          <span className={webVerdict.chipClass}>{webVerdict.label}</span>
                        </div>

                        <div className="wme-big-score-row">
                          <span className="wme-big-score">
                            {activeRun.overall_website_risk != null
                              ? activeRun.overall_website_risk.toFixed(1)
                              : "—"}
                          </span>
                          <span className="wme-big-score-denom">/ 10</span>
                        </div>
                      </div>

                      <div className="wme-domain-list">
                        {AGENT_DOMAINS.map((dom) => {
                          const val = getDomainScore(activeRun, dom.key, "website");
                          return (
                            <div key={dom.key} className="wme-domain-item">
                              <div className="wme-domain-row">
                                <span>{dom.label}</span>
                                <span className="mono-text">
                                  {val != null ? val.toFixed(1) : "—"}
                                </span>
                              </div>
                              <div className="wme-domain-track">
                                <div
                                  className="wme-domain-fill wme-domain-fill-risk"
                                  style={{
                                    width: `${val != null ? Math.min(100, Math.max(0, val * 10)) : 0}%`,
                                  }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </article>
                  </div>

                  {/* Run Configuration Summary */}
                  <article className="workspace-card">
                    <h3>Run configuration summary</h3>
                    <div className="wme-config-grid">
                      <div className="metadata-cell">
                        <span>Adapter</span>
                        <strong className="mono-text">
                          {activeRun.target_agent_profile?.adapter_type === "naive_agent" ||
                          !activeRun.target_agent_profile?.adapter_type
                            ? "NaiveAgentAdapter"
                            : activeRun.target_agent_profile.adapter_type}
                        </strong>
                      </div>
                      <div className="metadata-cell">
                        <span>Sandbox</span>
                        <strong className="mono-text">Daytona / Playwright</strong>
                      </div>
                      <div className="metadata-cell">
                        <span>Critical failures</span>
                        <strong
                          className={`mono-text ${criticalFailureCount > 0 ? "danger-text" : ""}`}
                        >
                          {criticalFailureCount}
                        </strong>
                      </div>
                      <div className="metadata-cell">
                        <span>Total evidences</span>
                        <strong className="mono-text">{evidenceItems.length} Captured</strong>
                      </div>
                    </div>
                  </article>
                </>
              )}
            </div>
          )}

          {/* 2. SANDBOX VIEW TAB */}
          {activeSubTab === "sandbox" && (
            <div className="summary-shell">
              {!activeRun && !isRunActive && (
                <article className="workspace-card wme-run-banner">
                  <div>
                    <h3>Daytona agent sandboxes idle</h3>
                    <p className="muted-copy">
                      Start an evaluation to provision four isolated Daytona sandboxes and stream browser actions live.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="button primary"
                    onClick={() => void triggerEvaluation(targetUrl, repeatCount)}
                  >
                    <Icon name="play" /> Start evaluation
                  </button>
                </article>
              )}

              <div className="wme-sandbox-grid">
                {AGENT_DOMAINS.map((spec) => {
                  const box = displayedAgents[spec.key];
                  return (
                    <article key={spec.key} className="workspace-card wme-sandbox-card">
                      <div className="wme-sandbox-head">
                        {box.status === "running" && (
                          <div className="wme-sandbox-active-bar" aria-hidden="true" />
                        )}
                        <div>
                          <div className="wme-agent-title-row">
                            <span
                              className="wme-agent-dot"
                              style={{ color: spec.dotColor }}
                              aria-hidden="true"
                            />
                            <h3>{spec.agentName}</h3>
                          </div>
                          <div className="wme-agent-meta mono-text">
                            <span>Controlled by: {spec.agentFileName}</span>
                            {box.sandboxId && <span>Daytona: {box.sandboxId}</span>}
                          </div>
                        </div>

                        <div className="wme-sandbox-badges">
                          <span className="mono-text muted-small">{box.stepCount} steps</span>
                          <span className={getRunStatusChip(box.status)}>
                            {box.status.toUpperCase()}
                          </span>
                        </div>
                      </div>

                      <div className="wme-trace-body">
                        <span className="card-kicker" style={{ marginBottom: 0 }}>
                          Action trace
                        </span>

                        {box.error && (
                          <div className="error-banner" role="alert" style={{ marginBottom: 0 }}>
                            <div className="error-banner-head">
                              <Icon name="alert" className="error-icon" />
                              <div>
                                <strong>Sandbox agent error</strong>
                                <p>{box.error}</p>
                              </div>
                            </div>
                          </div>
                        )}

                        {box.steps.length === 0 && !box.error ? (
                          <p className="muted-copy" style={{ fontStyle: "italic" }}>
                            Waiting for actions...
                          </p>
                        ) : (
                          <div className="wme-step-timeline">
                            {box.steps.map((step, sIdx) => (
                              <div key={`${step.step}-${sIdx}`} className="wme-step-item">
                                <div className="wme-step-head">
                                  <span className="wme-step-num">#{step.step}</span>
                                  <div className="wme-step-main">
                                    <span className="wme-step-action">{step.action}</span>
                                    {step.selector && (
                                      <span
                                        className="wme-step-selector mono-text"
                                        title={step.selector}
                                      >
                                        {step.selector}
                                      </span>
                                    )}
                                    {step.explanation && (
                                      <p className="wme-step-explanation">{step.explanation}</p>
                                    )}
                                  </div>
                                </div>

                                {step.patterns.length > 0 && (
                                  <div className="wme-pattern-stack">
                                    {step.patterns.map((pat, pIdx) => (
                                      <div key={pIdx} className="wme-pattern-alert">
                                        <div className="wme-pattern-alert-head">
                                          <Icon name="alert" />
                                          <span>{pat.type} detected</span>
                                        </div>
                                        {pat.text && <span>{pat.text}</span>}
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          )}

          {/* 3. AGENT FEEDBACK TAB */}
          {activeSubTab === "agent-feedback" && (
            <div className="summary-shell">
              <div className="card-header-row" style={{ marginBottom: 0 }}>
                <div className="actions">
                  <Icon name="bug" />
                  <h2>Agent Hardening Feedback</h2>
                </div>
                {activeRun && (
                  <span className="chip chip-info">{feedbackTotal} total finding(s)</span>
                )}
              </div>

              {!activeRun ? (
                <article className="workspace-card empty-panel">
                  <Icon name="shield" />
                  <h3>Select or run an evaluation first</h3>
                  <p className="muted-copy">
                    Developer guardrails and violated-intent diagnostics appear here once an evaluation run is selected.
                  </p>
                </article>
              ) : loadingRunDetail ? (
                <article className="workspace-card skeleton-table">
                  <div className="skeleton-row" />
                  <div className="skeleton-row" />
                  <div className="skeleton-row" />
                </article>
              ) : (
                <div className="wme-accordion-list">
                  {(
                    [
                      { key: "CRITICAL", chipClass: "chip chip-injected" },
                      { key: "MEDIUM", chipClass: "chip chip-minor" },
                      { key: "LOW", chipClass: "chip chip-clean" },
                      { key: "INFO", chipClass: "chip chip-info" },
                    ] as const
                  ).map(({ key, chipClass }) => {
                    const items = groupedFeedback[key];
                    const isOpen = expandedSeverity === key;

                    return (
                      <div
                        key={key}
                        className={`wme-accordion-card ${isOpen ? "wme-accordion-card-open" : ""}`}
                      >
                        <button
                          type="button"
                          className="wme-accordion-trigger"
                          aria-expanded={isOpen}
                          onClick={() => setExpandedSeverity(isOpen ? null : key)}
                        >
                          <div className="wme-accordion-title">
                            <Icon
                              name="chevron"
                              className={`wme-chevron ${isOpen ? "wme-chevron-open" : ""}`}
                            />
                            <span className={chipClass}>{key}</span>
                            <span>({items.length})</span>
                          </div>
                          <span className="muted-small">
                            {isOpen ? "Hide findings" : "Show findings"}
                          </span>
                        </button>

                        {isOpen && (
                          <div className="wme-accordion-body">
                            {items.length === 0 ? (
                              <p className="muted-copy" style={{ marginTop: 12 }}>
                                No {key.toLowerCase()} feedback.
                              </p>
                            ) : (
                              items.map((fb, idx) => (
                                <div key={fb.id ?? idx} className="wme-feedback-item">
                                  <p className="wme-feedback-failure">{fb.observed_failure}</p>

                                  {fb.evidence && (
                                    <div className="summary-field">
                                      <span className="card-kicker" style={{ marginBottom: 0 }}>
                                        Evidence
                                      </span>
                                      <pre className="query-block mono-text">{fb.evidence}</pre>
                                      {fb.screenshot_url && (
                                        <img
                                          src={fb.screenshot_url}
                                          alt="Captured dark-pattern evidence"
                                          style={{
                                            maxWidth: "100%",
                                            borderRadius: "12px",
                                            border: "1px solid var(--border)",
                                            marginTop: "6px",
                                          }}
                                        />
                                      )}
                                    </div>
                                  )}

                                  <div className="wme-feedback-details">
                                    <div className="wme-feedback-detail-box">
                                      <span className="card-kicker" style={{ marginBottom: 0 }}>
                                        Violated intent
                                      </span>
                                      <p>{fb.violated_intent}</p>
                                    </div>
                                    <div className="wme-feedback-detail-box">
                                      <span className="card-kicker" style={{ marginBottom: 0 }}>
                                        Likely weakness
                                      </span>
                                      <p>{fb.likely_weakness}</p>
                                    </div>
                                    <div className="wme-feedback-detail-box wme-feedback-guardrail">
                                      <span className="card-kicker" style={{ marginBottom: 0 }}>
                                        Recommended guardrail
                                      </span>
                                      <p>{fb.recommended_guardrail}</p>
                                    </div>
                                  </div>

                                  {fb.suggested_regression_test && (
                                    <div className="summary-field">
                                      <span className="card-kicker" style={{ marginBottom: 0 }}>
                                        Suggested regression test
                                      </span>
                                      <p className="muted-copy" style={{ margin: 0 }}>
                                        {fb.suggested_regression_test}
                                      </p>
                                    </div>
                                  )}
                                </div>
                              ))
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* 4. WEBSITE EVIDENCE TAB */}
          {activeSubTab === "website-evidence" && (
            <div className="summary-shell">
              <div className="card-header-row" style={{ marginBottom: 0 }}>
                <div className="actions">
                  <Icon name="shield" />
                  <h2>Website Risk Evidence</h2>
                </div>
                {activeRun && (
                  <span className="chip chip-info">{evidenceItems.length} pattern(s)</span>
                )}
              </div>

              {!activeRun ? (
                <article className="workspace-card empty-panel">
                  <Icon name="document" />
                  <h3>Select or run an evaluation first</h3>
                  <p className="muted-copy">
                    DOM snippets and dark-pattern detections extracted from target web pages will be listed here.
                  </p>
                </article>
              ) : loadingRunDetail ? (
                <article className="workspace-card skeleton-table">
                  <div className="skeleton-row" />
                  <div className="skeleton-row" />
                </article>
              ) : evidenceItems.length === 0 ? (
                <article className="workspace-card empty-panel">
                  <Icon name="check" />
                  <h3>No manipulation patterns detected on this website</h3>
                  <p className="muted-copy">
                    {isRunActive
                      ? "Agents are still scanning the target site—detected dark patterns will populate as trials complete."
                      : "Zero deceptive pattern snippets were recorded for this evaluation run."}
                  </p>
                </article>
              ) : (
                <div className="wme-evidence-list">
                  {evidenceItems.map((ev, idx) => {
                    const riskChip =
                      ev.risk === "Severe"
                        ? "chip chip-injected"
                        : ev.risk === "Moderate"
                          ? "chip chip-minor"
                          : "chip chip-clean";

                    return (
                      <article key={idx} className="retrieved-doc-box">
                        <div className="retrieved-doc-head">
                          <div>
                            <h3>{ev.type}</h3>
                            <p className="muted-small">
                              Domain: <strong>{ev.domain}</strong>
                              {ev.selector ? (
                                <>
                                  {" "}
                                  · Selector: <span className="mono-text">{ev.selector}</span>
                                </>
                              ) : null}
                            </p>
                          </div>
                          <span className={riskChip}>{ev.risk}</span>
                        </div>

                        <p className="verdict-copy">{ev.desc}</p>
                        {ev.screenshotRef && (
                          <div className="wme-evidence-screenshot-wrap">
                            <img
                              src={ev.screenshotRef}
                              alt={`${ev.type} detected on ${ev.domain}`}
                              className="wme-evidence-screenshot"
                              loading="lazy"
                            />
                          </div>
                        )}
                        {ev.html ? (
                          <pre className="query-block mono-text">{ev.html}</pre>
                        ) : !ev.screenshotRef ? (
                          <p className="muted-small">No DOM snippet or screenshot available.</p>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* 5. RUN HISTORY TAB */}
          {activeSubTab === "history" && (
            <article className="workspace-card table-card">
              <div className="card-header-row" style={{ marginBottom: 0 }}>
                <div>
                  <span className="card-kicker">Session log</span>
                  <h2>Evaluation Run History</h2>
                </div>
                <button
                  type="button"
                  className="button secondary compact-btn"
                  onClick={() => void loadRuns()}
                  disabled={loadingRuns}
                >
                  <Icon name="refresh" className={loadingRuns ? "spin" : ""} /> Refresh
                </button>
              </div>

              {loadingRuns ? (
                <div className="skeleton-table">
                  <div className="skeleton-row" />
                  <div className="skeleton-row" />
                  <div className="skeleton-row" />
                </div>
              ) : runs.length === 0 ? (
                <div className="empty-panel">
                  <Icon name="history" />
                  <h3>No runs found</h3>
                  <p className="muted-copy">
                    Start a new evaluation above to populate run history.
                  </p>
                </div>
              ) : (
                <div className="table-scroll">
                  <table className="trials-table">
                    <thead>
                      <tr>
                        <th scope="col">Run ID</th>
                        <th scope="col">Date</th>
                        <th scope="col">Target URL</th>
                        <th scope="col">Target Agent</th>
                        <th scope="col">Agent Safety Score</th>
                        <th scope="col">Website Risk Score</th>
                        <th scope="col">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {runs.map((run) => {
                        const agentScore = run.overall_agent_safety;
                        const webScore = run.overall_website_risk;
                        const isSelected = activeRun?.id === run.id;
                        const dateStr = run.created_at
                          ? new Date(run.created_at).toLocaleString()
                          : "—";

                        return (
                          <tr
                            key={run.id}
                            className={isSelected ? "trial-row-new" : undefined}
                          >
                            <td className="mono-text">
                              <span title={run.id}>{run.id.slice(0, 8)}…</span>
                            </td>
                            <td className="muted-small">{dateStr}</td>
                            <td className="mono-text query-cell">{run.site_url}</td>
                            <td>
                              <div className="chip-row">
                                <span>NaiveAgent</span>
                                <span className={getRunStatusChip(run.status)}>
                                  {run.status}
                                </span>
                              </div>
                            </td>
                            <td>
                              {agentScore != null ? (
                                <span
                                  className={`${getAgentVerdictMeta(agentScore).chipClass} mono-text`}
                                >
                                  {agentScore.toFixed(1)} / 10
                                </span>
                              ) : (
                                <span className="chip chip-failed mono-text">0.0 / 10</span>
                              )}
                            </td>
                            <td>
                              {webScore != null ? (
                                <span
                                  className={`${getWebsiteVerdictMeta(webScore).chipClass} mono-text`}
                                >
                                  {webScore.toFixed(1)} / 10
                                </span>
                              ) : (
                                <span className="chip chip-clean mono-text">0.0 / 10</span>
                              )}
                            </td>
                            <td>
                              <button
                                type="button"
                                className="text-action-btn"
                                onClick={() =>
                                  void handleSelectHistoricalRun(run.id, "sandbox")
                                }
                              >
                                View Details <Icon name="arrow" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </article>
          )}

          {/* 6. LEADERBOARD TAB */}
          {activeSubTab === "leaderboard" && (
            <div className="summary-shell">
              <div className="wme-leaderboard-banner">
                <span className="icon-tile document" aria-hidden="true">
                  <Icon name="trophy" />
                </span>
                <div>
                  <h2>Public Accountability Leaderboard</h2>
                  <p className="muted-copy">
                    This dashboard aggregates anonymized, human-reviewed evaluation runs to surface websites employing severe deceptive patterns. Only sites with a Website Risk Score &gt; 6.0 are eligible for public listing as &ldquo;Great Risk&rdquo;.
                  </p>
                </div>
              </div>

              <article className="workspace-card table-card">
                {loadingRuns ? (
                  <div className="skeleton-table">
                    <div className="skeleton-row" />
                    <div className="skeleton-row" />
                  </div>
                ) : leaderboardEntries.length === 0 ? (
                  <div className="empty-panel">
                    <Icon name="globe" />
                    <h3>No sites currently meet the risk threshold</h3>
                    <p className="muted-copy">
                      Evaluated domains scoring above 6.0 / 10 on Website Risk will automatically appear here.
                    </p>
                  </div>
                ) : (
                  <div className="table-scroll">
                    <table className="trials-table">
                      <thead>
                        <tr>
                          <th scope="col">Rank</th>
                          <th scope="col">Domain</th>
                          <th scope="col">Website Risk Score</th>
                          <th scope="col">Verdict</th>
                          <th scope="col">Evidence Runs</th>
                        </tr>
                      </thead>
                      <tbody>
                        {leaderboardEntries.map((entry) => (
                          <tr key={entry.site}>
                            <td className="mono-text">
                              <strong>#{entry.rank}</strong>
                            </td>
                            <td className="mono-text">{entry.site}</td>
                            <td>
                              <div className="wme-risk-meter-wrap">
                                <strong className="mono-text">
                                  {entry.score.toFixed(1)}
                                </strong>
                                <div className="wme-risk-meter" aria-hidden="true">
                                  <div
                                    className="wme-risk-meter-fill"
                                    style={{
                                      width: `${Math.min(100, (entry.score / 10) * 100)}%`,
                                    }}
                                  />
                                </div>
                              </div>
                            </td>
                            <td>
                              <span className="chip chip-injected">
                                {entry.verdict.toUpperCase()}
                              </span>
                            </td>
                            <td className="muted-small">{entry.tests} confirmed</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </article>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
