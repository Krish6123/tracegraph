import type { ReactNode } from "react";
import type { Summary } from "../api";
import { repoDisplayName } from "../graph";

export type Screen = "Repository" | "Overview" | "Graph" | "Impact" | "Git Changes";

export const SCREENS: Array<{ id: Screen; label: string; topbarLabel: string }> = [
  { id: "Repository", label: "Repository", topbarLabel: "Repository" },
  { id: "Overview", label: "Overview", topbarLabel: "Overview" },
  { id: "Graph", label: "Graph", topbarLabel: "Graph" },
  { id: "Impact", label: "Impact", topbarLabel: "Impact Analysis" },
  { id: "Git Changes", label: "Git Changes", topbarLabel: "Git Changes" },
];

type ShellProps = {
  screen: Screen;
  onSelectScreen: (screen: Screen) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  focusMode?: boolean;
  analysis: Summary | null;
  edgeCount: number;
  children: ReactNode;
};

function NavIcon({ screen }: { screen: Screen }) {
  switch (screen) {
    case "Repository":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
        </svg>
      );
    case "Overview":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect width="7" height="7" x="3" y="3" rx="1" />
          <rect width="7" height="7" x="14" y="3" rx="1" />
          <rect width="7" height="7" x="14" y="14" rx="1" />
          <rect width="7" height="7" x="3" y="14" rx="1" />
        </svg>
      );
    case "Graph":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="18" r="3" />
          <circle cx="6" cy="6" r="3" />
          <circle cx="18" cy="6" r="3" />
          <path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9" />
          <path d="M12 12v3" />
        </svg>
      );
    case "Impact":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="10" />
          <circle cx="12" cy="12" r="6" />
          <circle cx="12" cy="12" r="2" />
        </svg>
      );
    case "Git Changes":
      return (
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="3" />
          <line x1="3" x2="9" y1="12" y2="12" />
          <line x1="15" x2="21" y1="12" y2="12" />
        </svg>
      );
  }
}

function SidebarFooter({ screen, analysis, edgeCount }: { screen: Screen; analysis: Summary | null; edgeCount: number }) {
  if (!analysis) {
    return (
      <div className="sidebar-footer">
        <div className="status-line">
          <span className="status-dot" aria-hidden="true" />
          <span>Local AST Analyzer</span>
        </div>
        <div className="status-sub">Read-only · No execution</div>
      </div>
    );
  }

  if (screen === "Graph") {
    return (
      <div className="sidebar-footer">
        <div className="status-sub c-text tabular-nums">
          {analysis.total_entities.toLocaleString()} entities · {edgeCount.toLocaleString()} edges
        </div>
        <div className="status-sub">ELK layered &amp; fCoSE</div>
      </div>
    );
  }

  if (screen === "Impact") {
    return (
      <div className="sidebar-footer">
        <div className="status-sub c-text">Propagation Scope</div>
        <div className="status-sub">IMPORTS · CALLS · INSTANTIATES</div>
      </div>
    );
  }

  if (screen === "Git Changes") {
    return (
      <div className="sidebar-footer">
        <div className="status-sub c-primary">
          {analysis.commit_hash ? `Baseline: ${analysis.commit_hash.slice(0, 7)}` : "No Git baseline"}
        </div>
        <div className="status-sub">File-level entity mapping</div>
      </div>
    );
  }

  return (
    <div className="sidebar-footer">
      <div className="status-line">
        <span className="status-dot" aria-hidden="true" />
        <span>Local AST Analyzer</span>
      </div>
      <div className="status-sub tabular-nums" title={analysis.analysis_id}>
        ID: {analysis.analysis_id.slice(0, 13)}
      </div>
    </div>
  );
}

export function Shell({
  screen,
  onSelectScreen,
  collapsed,
  onToggleCollapse,
  focusMode = false,
  analysis,
  edgeCount,
  children,
}: ShellProps) {
  const screenMeta = SCREENS.find((s) => s.id === screen)!;
  const repoLabel = analysis ? repoDisplayName(analysis.repository_path) : null;

  return (
    <div className={focusMode ? "app-shell focus-mode" : "app-shell"}>
      <aside className={collapsed ? "sidebar collapsed" : "sidebar"} aria-label="Primary navigation">
        <div>
          <div className="sidebar-brand-bar">
            <div className="brand-group">
              <svg width="20" height="20" viewBox="0 0 32 32" fill="none" aria-hidden="true">
                <path d="M5 9L13 16L5 23" stroke="#5ED0D8" strokeWidth="2.5" strokeLinecap="square" />
                <path d="M16 11L21 16L16 21L11 16L16 11Z" stroke="#FBBF24" strokeWidth="2.2" />
                <path d="M21 16H28" stroke="#5ED0D8" strokeWidth="2.5" strokeLinecap="square" />
              </svg>
              <span className="brand-title">TRACEGRAPH</span>
            </div>
            <button
              type="button"
              className="icon-btn sidebar-toggle-btn"
              onClick={onToggleCollapse}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              aria-expanded={!collapsed}
              title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect width="18" height="18" x="3" y="3" rx="2" />
                <path d="M9 3v18" />
              </svg>
            </button>
          </div>

          <nav aria-label="Workspace views" className="sidebar-nav">
            {SCREENS.map((item) => {
              const active = screen === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={active ? "nav-item active" : "nav-item"}
                  aria-current={active ? "page" : undefined}
                  title={collapsed ? item.label : undefined}
                  onClick={() => onSelectScreen(item.id)}
                >
                  <NavIcon screen={item.id} />
                  <span className="nav-label">{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <SidebarFooter screen={screen} analysis={analysis} edgeCount={edgeCount} />
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div className="breadcrumbs">
            <span className="muted">Tracegraph</span>
            <span className="sep" aria-hidden="true">/</span>
            <span className="current">{screenMeta.topbarLabel}</span>
            {repoLabel && (
              <>
                <span className="divider" aria-hidden="true">|</span>
                <span className="repo-crumb" title={analysis?.repository_path}>
                  {screen === "Overview" ? analysis?.repository_path : repoLabel}
                </span>
              </>
            )}
          </div>
          {!analysis ? (
            <span className="topbar-badge muted">Local FastAPI Backend</span>
          ) : analysis.commit_hash ? (
            <span className="topbar-badge tabular-nums" title={`Baseline commit ${analysis.commit_hash}`}>
              {screen === "Overview" ? `baseline ${analysis.commit_hash.slice(0, 7)}` : analysis.commit_hash.slice(0, 7)}
            </span>
          ) : (
            <span className="topbar-badge muted">unversioned</span>
          )}
        </header>

        {children}
      </div>
    </div>
  );
}

export function EmptyAnalysisState({ onGoToRepo }: { onGoToRepo: () => void }) {
  return (
    <section className="panel empty-panel">
      <h2 className="headline-md">No repository analyzed yet</h2>
      <p className="subcopy">Run static analysis on a local Python repository to populate this view.</p>
      <button type="button" className="btn-primary" onClick={onGoToRepo}>
        Select repository →
      </button>
    </section>
  );
}
