import type { FormEvent } from "react";

type RepositoryViewProps = {
  repoPath: string;
  onChangePath: (value: string) => void;
  onSubmit: (event: FormEvent) => void;
  onRetry: () => void;
  busy: boolean;
  error: string;
};

function isPathError(message: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes("does not exist") || lower.includes("not a directory");
}

export function RepositoryView({
  repoPath,
  onChangePath,
  onSubmit,
  onRetry,
  busy,
  error,
}: RepositoryViewProps) {
  const pathInvalid = Boolean(error) && isPathError(error);

  return (
    <main className="page-content narrow">
      <section className="page-header">
        <div>
          <h1 className="display-title">Select local repository</h1>
          <p className="subtitle">
            Enter the filesystem path to a local Python repository accessible to the local analyzer. Tracegraph
            parses <code className="inline-code">.py</code> files statically without executing project code.
          </p>
        </div>
      </section>

      <form className="panel panel-pad stack-md" onSubmit={onSubmit}>
        <div className="metric-header">
          <label htmlFor="repo-path" className="section-title">
            Local Directory Path
          </label>
          <span className="mono c-muted" style={{ fontSize: "12px" }}>
            Recursive .py scan
          </span>
        </div>

        <div className="repo-form-row">
          <input
            id="repo-path"
            type="text"
            className="text-input lg"
            required
            value={repoPath}
            onChange={(event) => onChangePath(event.target.value)}
            placeholder="/workspace/my-project or C:\path\to\repository"
            disabled={busy}
          />
          <button type="submit" className="btn-primary" disabled={busy || !repoPath.trim()}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polygon points="6 3 20 12 6 21 6 3" />
            </svg>
            <span>{busy ? "Analyzing…" : "Analyze repository"}</span>
          </button>
        </div>

        {!busy && !error && (
          <div className="repo-form-meta">
            <span>Path must be accessible to the local analyzer on this machine.</span>
            <span className="mono" style={{ fontSize: "12px" }}>
              Packages detected via __init__.py
            </span>
          </div>
        )}

        {busy && (
          <div className="loading-box" role="status" aria-live="polite">
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                className="c-primary animate-spin"
                aria-hidden="true"
              >
                <path d="M21 12a9 9 0 1 1-6.219-8.56" />
              </svg>
              <span className="section-title">Analyzing Python AST and building dependency graph…</span>
            </div>
            <div className="progress-track" aria-hidden="true">
              <div className="progress-bar" />
            </div>
            <p className="subcopy">
              Extracting FILE, CLASS, and FUNCTION entities, resolving CONTAINS, IMPORTS, CALLS, and INSTANTIATES
              edges, and checking Git baseline state.
            </p>
          </div>
        )}

        {!busy && error && pathInvalid && (
          <div className="alert-error" role="alert">
            <div className="alert-error-body">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" className="c-error" style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" x2="12" y1="8" y2="12" />
                <line x1="12" x2="12.01" y1="16" y2="16" />
              </svg>
              <div>
                <div className="section-title" style={{ color: "var(--on-error-container)" }}>
                  Repository path is invalid or inaccessible
                </div>
                <p className="subcopy" style={{ color: "var(--on-error-container)", marginTop: "4px" }}>
                  {error}
                </p>
              </div>
            </div>
          </div>
        )}

        {!busy && error && !pathInvalid && (
          <div className="alert-error" role="alert">
            <div className="alert-error-body">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" className="c-error" style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true">
                <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
                <path d="M12 9v4" />
                <path d="M12 17h.01" />
              </svg>
              <div>
                <div className="section-title" style={{ color: "var(--on-error-container)" }}>
                  Analysis request failed
                </div>
                <p className="subcopy" style={{ color: "var(--on-error-container)", marginTop: "4px" }}>
                  {error}
                </p>
              </div>
            </div>
            <button type="button" className="btn-danger-outline" onClick={onRetry}>
              Retry
            </button>
          </div>
        )}
      </form>

      <section className="panel-low">
        <div className="panel-header">
          <h2 className="section-title">Analysis Scope</h2>
        </div>
        <div className="scope-grid">
          <div className="scope-cell">
            <div className="scope-cell-title">Entities</div>
            <p>
              Extracts <code className="inline-code">FILE</code>, <code className="inline-code">CLASS</code>, and{" "}
              <code className="inline-code">FUNCTION</code> definitions via Python AST.
            </p>
          </div>
          <div className="scope-cell">
            <div className="scope-cell-title">Relationships</div>
            <p>
              Builds directed <code className="inline-code">CONTAINS</code>, <code className="inline-code">IMPORTS</code>,{" "}
              <code className="inline-code">CALLS</code>, and <code className="inline-code">INSTANTIATES</code> edges.
            </p>
          </div>
          <div className="scope-cell">
            <div className="scope-cell-title">Diagnostics &amp; Git</div>
            <p>
              Reports Python <code className="inline-code">SyntaxError</code> files and records the Git baseline commit
              when the target is a Git repository root.
            </p>
          </div>
        </div>
      </section>
    </main>
  );
}
