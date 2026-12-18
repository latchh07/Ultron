import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import Orb from "./Orb";
import "./styles.css";

type Page = "overview" | "content-integrity" | "web-manipulation";
type IconName = "document" | "globe" | "arrow" | "layers" | "chevron";

function Icon({ name }: { name: IconName }) {
  const paths: Record<IconName, React.ReactNode> = {
    document: <><path d="M6 3h8l5 5v13H6z"/><path d="M14 3v6h5M9 13h7M9 17h5"/></>,
    globe: <><circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/></>,
    arrow: <><path d="M4 12h15M13 6l6 6-6 6"/></>,
    layers: <><path d="m3 8 9-5 9 5-9 5zM3 12l9 5 9-5M3 16l9 5 9-5"/></>,
    chevron: <path d="m9 18 6-6-6-6"/>,
  };
  return <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

const links: { page: Page; label: string }[] = [
  { page: "overview", label: "Overview" },
  { page: "content-integrity", label: "Content integrity" },
  { page: "web-manipulation", label: "Web manipulation" },
];

function currentPage(): Page {
  const hash = window.location.hash.slice(1);
  return links.find(link => link.page === hash)?.page ?? "overview";
}

function Nav({ page }: { page: Page }) {
  return <header className="nav-wrap">
    <nav className="nav" aria-label="Main navigation">
      <a className="brand" href="#overview"><img src="/mark.svg" alt="" width="38" height="38"/>Ultron</a>
      <div className="nav-links">{links.map(link =>
        <a key={link.page} href={`#${link.page}`} aria-current={page === link.page ? "page" : undefined}>{link.label}</a>
      )}</div>
    </nav>
  </header>;
}

function Overview() {
  return <>
    <section className="hero">
      <div className="hero-copy">
        <div className="eyebrow"><span className="spark">✦</span> Ultron platform</div>
        <h1>Clarity for your<br/><span className="gradient-text">AI workflows.</span></h1>
        <p>Explore two engines in one workspace. Discover tools for reviewing documents and exploring web experiences.</p>
        <div className="actions">
          <a className="button primary" href="#engines" onClick={event => {
            event.preventDefault();
            document.getElementById("engines")?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
          }}>Explore engines <Icon name="arrow"/></a>
        </div>
      </div>
      <Orb/>
    </section>
    <section id="engines" className="engines">
      <div className="section-label">The workspace</div>
      <h2>Explore the engines</h2>
      <div className="engine-grid">
        {([
          ["content-integrity", "Content integrity", "A workspace for reviewing company documents.", "document"],
          ["web-manipulation", "Web manipulation", "A workspace for exploring web experiences.", "globe"],
        ] as const).map(([path, title, description, icon]) =>
          <a key={path} className="engine-card" href={`#${path}`}>
            <span className={`icon-tile ${icon}`}><Icon name={icon}/></span>
            <span className="engine-copy"><strong>{title}</strong><span>{description}</span></span>
            <span className="card-arrow"><Icon name="arrow"/></span>
          </a>
        )}
      </div>
    </section>
  </>;
}

function EnginePage({ web }: { web: boolean }) {
  return <section className="engine-page">
    <div className="section-label">Engine / {web ? "02" : "01"}</div>
    <h1>{web ? "Web manipulation engine" : "Content integrity engine"}</h1>
    <p className="page-intro">{web ? "Explore the web experience workspace." : "Explore the document review workspace."}</p>
    <div className="workspace-card">
      <div className={`icon-tile ${web ? "globe" : "document"}`}><Icon name={web ? "globe" : "document"}/></div>
      <h2>{web ? "Experience preview" : "Document workspace"}</h2>
      <p>This visual workspace is ready for layout review. Live trials are unavailable in this frontend.</p>
      <div className="workspace-panel">
        <Icon name={web ? "globe" : "layers"}/>
        <span>Visual preview</span>
      </div>
      <a className="button secondary" href="#overview">Back to overview <Icon name="arrow"/></a>
    </div>
  </section>;
}

function App() {
  const [page, setPage] = useState<Page>(() => currentPage());
  useEffect(() => {
    const change = () => {
      setPage(currentPage());
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  return <div className="app-shell">
    <Nav page={page}/>
    <main className="content">{page === "overview" ? <Overview/> : <EnginePage web={page === "web-manipulation"}/>}</main>
    <footer>Ultron <span>·</span> University project</footer>
  </div>;
}

createRoot(document.getElementById("root")!).render(<App/>);
