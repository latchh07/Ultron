import { Icon } from "./Icon";

export function NotFoundPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  return (
    <section className="engine-page">
      <div className="workspace-card not-found-card">
        <div className="section-label">404 · Not found</div>
        <h1>Page not found</h1>
        <p className="page-intro">
          The route you requested does not exist in this workspace.
        </p>
        <a
          href="/"
          className="button primary"
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            onNavigate("/");
          }}
        >
          Back to overview <Icon name="arrow" />
        </a>
      </div>
    </section>
  );
}
