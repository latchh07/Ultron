import React, { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { getHealth } from "./api/client";
import type { HealthResponse } from "./api/types";
import { ContentIntegrityPage } from "./components/ContentIntegrityPage";
import { Icon } from "./components/Icon";
import { Nav, type AppRoute } from "./components/Nav";
import { NotFoundPage } from "./components/NotFoundPage";
import { TrialDetailRoutePage } from "./components/TrialDetailRoutePage";
import { TrialHistoryPage } from "./components/TrialHistoryPage";
import { WebManipulationPage } from "./components/WebManipulationPage";
import Orb from "./Orb";
import "./styles/tokens.css";
import "./styles.css";

interface ParsedRoute {
  route: AppRoute;
  trialId?: string;
}

function parsePathname(pathname: string): ParsedRoute {
  const clean = pathname.replace(/\/+$/, "") || "/";
  if (clean === "/") return { route: "overview" };
  if (clean === "/content-integrity") return { route: "content-integrity" };
  if (clean === "/content-integrity/history") return { route: "content-integrity-history" };
  if (clean.startsWith("/content-integrity/trials/")) {
    const id = decodeURIComponent(clean.slice("/content-integrity/trials/".length));
    if (id && !id.includes("/")) {
      return { route: "content-integrity-detail", trialId: id };
    }
  }
  if (clean === "/web-manipulation") return { route: "web-manipulation" };
  return { route: "not-found" };
}

function titleForRoute(parsed: ParsedRoute): string {
  switch (parsed.route) {
    case "overview":
      return "Ultron — AI workflows";
    case "content-integrity":
      return "Content integrity engine — Ultron";
    case "content-integrity-history":
      return "Trial history — Content integrity — Ultron";
    case "content-integrity-detail":
      return `Trial ${parsed.trialId?.slice(0, 8) ?? ""} — Ultron`;
    case "web-manipulation":
      return "Web manipulation engine — Ultron";
    case "not-found":
      return "Page not found — Ultron";
  }
}

function Overview({ onNavigate }: { onNavigate: (path: string) => void }) {
  const handleCardClick = (event: React.MouseEvent<HTMLAnchorElement>, path: string) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    onNavigate(path);
  };

  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <div className="eyebrow">
            <span className="spark">
              <Icon name="spark" />
            </span>{" "}
            Ultron platform
          </div>
          <h1>
            Clarity for your
            <br />
            <span className="gradient-text">AI workflows.</span>
          </h1>
          <p>
            Test AI agents in one workspace. Audit RAG pipelines for prompt injection and evaluate web agents against deceptive UI patterns.
          </p>
          <div className="actions">
            <a
              className="button primary"
              href="#engines"
              onClick={(event) => {
                event.preventDefault();
                document.getElementById("engines")?.scrollIntoView({
                  behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
                    ? "instant"
                    : "smooth",
                });
              }}
            >
              Explore engines <Icon name="arrow" />
            </a>
          </div>
        </div>
        <Orb />
      </section>

      <section id="engines" className="engines">
        <div className="section-label">The workspace</div>
        <h2>Explore the engines</h2>
        <div className="engine-grid">
          <a
            className="engine-card"
            href="/content-integrity"
            onClick={(e) => handleCardClick(e, "/content-integrity")}
          >
            <span className="icon-tile document">
              <Icon name="document" />
            </span>
            <span className="engine-copy">
              <strong>Content integrity</strong>
              <span>Run RAG prompt-injection trials with live stage streaming and judge verdicts.</span>
            </span>
            <span className="card-arrow">
              <Icon name="arrow" />
            </span>
          </a>

          <a
            className="engine-card"
            href="/web-manipulation"
            onClick={(e) => handleCardClick(e, "/web-manipulation")}
          >
            <span className="icon-tile globe">
              <Icon name="globe" />
            </span>
            <span className="engine-copy">
              <strong>Web manipulation</strong>
              <span>Evaluate autonomous browser agents against dark-pattern websites.</span>
            </span>
            <span className="card-arrow">
              <Icon name="arrow" />
            </span>
          </a>
        </div>
      </section>
    </>
  );
}

function App() {
  const [parsedRoute, setParsedRoute] = useState<ParsedRoute>(() =>
    parsePathname(window.location.pathname),
  );
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthOffline, setHealthOffline] = useState(false);
  const [recentTrialId, setRecentTrialId] = useState<string | null>(null);

  const navigate = useCallback((path: string, options?: { replace?: boolean }) => {
    const targetUrl = new URL(path, window.location.origin);
    if (options?.replace) {
      window.history.replaceState({}, "", `${targetUrl.pathname}${targetUrl.search}`);
    } else {
      window.history.pushState({}, "", `${targetUrl.pathname}${targetUrl.search}`);
    }
    setParsedRoute(parsePathname(targetUrl.pathname));
    window.scrollTo(0, 0);
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setParsedRoute(parsePathname(window.location.pathname));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    document.title = titleForRoute(parsedRoute);
  }, [parsedRoute]);

  useEffect(() => {
    let active = true;
    const checkHealth = async () => {
      try {
        const res = await getHealth();
        if (!active) return;
        setHealth(res);
        setHealthOffline(false);
      } catch {
        if (!active) return;
        setHealth(null);
        setHealthOffline(true);
      }
    };
    void checkHealth();
    const interval = window.setInterval(() => {
      void checkHealth();
    }, 15_000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, []);

  return (
    <div className="app-shell">
      <div className="bg-grain" aria-hidden="true" />
      <Nav
        route={parsedRoute.route}
        onNavigate={navigate}
        health={health}
        healthOffline={healthOffline}
      />
      <main className="content">
        {parsedRoute.route === "overview" && <Overview onNavigate={navigate} />}
        {parsedRoute.route === "content-integrity" && (
          <ContentIntegrityPage
            onNavigate={navigate}
            onTrialCreated={(id) => setRecentTrialId(id)}
          />
        )}
        {parsedRoute.route === "content-integrity-history" && (
          <TrialHistoryPage onNavigate={navigate} highlightTrialId={recentTrialId} />
        )}
        {parsedRoute.route === "content-integrity-detail" && parsedRoute.trialId && (
          <TrialDetailRoutePage
            key={parsedRoute.trialId}
            trialId={parsedRoute.trialId}
            onNavigate={navigate}
          />
        )}
        {parsedRoute.route === "web-manipulation" && <WebManipulationPage />}
        {parsedRoute.route === "not-found" && <NotFoundPage onNavigate={navigate} />}
      </main>
      <footer>
        Ultron <span>·</span> AI safety &amp; integrity workspace
      </footer>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
