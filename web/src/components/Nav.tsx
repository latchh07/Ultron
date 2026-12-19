import type { HealthResponse } from "../api/types";

export type AppRoute =
  | "overview"
  | "content-integrity"
  | "content-integrity-history"
  | "content-integrity-detail"
  | "web-manipulation"
  | "not-found";

interface NavProps {
  route: AppRoute;
  onNavigate: (path: string) => void;
  health: HealthResponse | null;
  healthOffline: boolean;
}

export function Nav({ route, onNavigate, health, healthOffline }: NavProps) {
  const isCi =
    route === "content-integrity" ||
    route === "content-integrity-history" ||
    route === "content-integrity-detail";

  const items = [
    { path: "/", label: "Overview", active: route === "overview" },
    { path: "/content-integrity", label: "Content integrity", active: isCi },
    { path: "/web-manipulation", label: "Web manipulation", active: route === "web-manipulation" },
  ];

  const handleLinkClick = (event: React.MouseEvent<HTMLAnchorElement>, path: string) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    onNavigate(path);
  };

  let healthLabel = "Checking API";
  let healthClass = "health-pill health-checking";
  if (healthOffline) {
    healthLabel = "API offline";
    healthClass = "health-pill health-offline";
  } else if (health?.status === "ok") {
    const activeProvider = (health.llm_provider || health.llm_mode || "kimi").toUpperCase();
    healthLabel = `API online · ${activeProvider}`;
    healthClass = "health-pill health-ok";
  } else if (health?.status === "degraded") {
    healthLabel = "API degraded";
    healthClass = "health-pill health-degraded";
  }

  return (
    <header className="nav-wrap">
      <nav className="nav" aria-label="Main navigation">
        <a className="brand" href="/" onClick={(e) => handleLinkClick(e, "/")}>
          <img src="/mark.svg" alt="" width="38" height="38" />
          Ultron
        </a>
        <div className="nav-links">
          {items.map((item) => (
            <a
              key={item.path}
              href={item.path}
              aria-current={item.active ? "page" : undefined}
              onClick={(e) => handleLinkClick(e, item.path)}
            >
              {item.label}
            </a>
          ))}
        </div>
        <div
          className={healthClass}
          role="status"
          aria-live="polite"
          title={
            health
              ? `Service: ${health.service} | DB: ${health.supabase} | Active trials: ${health.active_trials}`
              : "Backend health status"
          }
        >
          <span className="health-dot" aria-hidden="true" />
          <span>{healthLabel}</span>
        </div>
      </nav>
    </header>
  );
}
