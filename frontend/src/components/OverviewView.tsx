import type { Entity, Relationship, Summary } from "../api";
import {
  computePackageStats,
  countEntitiesByType,
  countRelationshipsByType,
  repoDisplayName,
} from "../graph";
import { EmptyAnalysisState, type Screen } from "./Shell";

type OverviewViewProps = {
  analysis: Summary | null;
  entities: Entity[];
  relationships: Relationship[];
  busy: boolean;
  error: string;
  onRefresh: () => void;
  onNavigate: (screen: Screen) => void;
};

function pct(part: number, total: number): string {
  if (total <= 0 || part <= 0) return "0%";
  return `${(part / total) * 100}%`;
}

export function OverviewView({
  analysis,
  entities,
  relationships,
  busy,
  error,
  onRefresh,
  onNavigate,
}: OverviewViewProps) {
  if (!analysis) {
    return (
      <main className="page-content">
        <EmptyAnalysisState onGoToRepo={() => onNavigate("Repository")} />
      </main>
    );
  }

  const entityCounts = countEntitiesByType(entities);
  const relCounts = countRelationshipsByType(relationships);
  const packages = analysis.packages ?? [];
  const packageRows = computePackageStats(packages, entities);
  const parseErrors = analysis.parse_errors ?? [];

  return (
    <main className="page-content">
      {error && (
        <div className="alert-error" role="alert">
          <div className="alert-error-body">
            <span>{error}</span>
          </div>
        </div>
      )}

      <section className="page-header">
        <div>
          <h1 className="display-title">{repoDisplayName(analysis.repository_path)}</h1>
          <p className="subtitle">
            Static AST analysis summary across{" "}
            <span className="mono c-text tabular-nums">{entityCounts.total.toLocaleString()}</span> entities,{" "}
            <span className="mono c-text tabular-nums">{relCounts.total.toLocaleString()}</span> relationships, and{" "}
            <span className="mono c-text tabular-nums">{packages.length.toLocaleString()}</span>{" "}
            {packages.length === 1 ? "package" : "packages"}.
          </p>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
          <button type="button" className="btn-primary" onClick={() => onNavigate("Graph")}>
            Open Graph
          </button>
          <button type="button" className="btn-secondary" onClick={() => onNavigate("Impact")}>
            Inspect Impact
          </button>
          <button type="button" className="btn-secondary" onClick={() => onNavigate("Git Changes")}>
            Git Changes
          </button>
        </div>
      </section>

      <section className="two-col-grid">
        <article className="panel panel-pad stack-md">
          <div className="metric-header">
            <h2 className="section-title">Extracted Entities</h2>
            <span className="metric-total c-primary tabular-nums">{entityCounts.total.toLocaleString()}</span>
          </div>
          <div className="seg-bar" aria-label="Entity type breakdown bar">
            <div style={{ width: pct(entityCounts.file, entityCounts.total), background: "var(--on-surface-variant)" }} title={`FILE: ${entityCounts.file}`} />
            <div style={{ width: pct(entityCounts.class, entityCounts.total), background: "var(--secondary)" }} title={`CLASS: ${entityCounts.class}`} />
            <div style={{ width: pct(entityCounts.function, entityCounts.total), background: "var(--primary)" }} title={`FUNCTION: ${entityCounts.function}`} />
          </div>
          <div className="seg-stats-3">
            <div>
              <div className="stat-label c-muted">FILE</div>
              <div className="stat-val tabular-nums">{entityCounts.file.toLocaleString()}</div>
            </div>
            <div>
              <div className="stat-label c-secondary">CLASS</div>
              <div className="stat-val tabular-nums">{entityCounts.class.toLocaleString()}</div>
            </div>
            <div>
              <div className="stat-label c-primary">FUNCTION</div>
              <div className="stat-val tabular-nums">{entityCounts.function.toLocaleString()}</div>
            </div>
          </div>
        </article>

        <article className="panel panel-pad stack-md">
          <div className="metric-header">
            <h2 className="section-title">Directed Relationships</h2>
            <span className="metric-total c-text tabular-nums">{relCounts.total.toLocaleString()}</span>
          </div>
          <div className="seg-bar" aria-label="Relationship type breakdown bar">
            <div style={{ width: pct(relCounts.CONTAINS, relCounts.total), background: "var(--on-surface-variant)" }} title={`CONTAINS: ${relCounts.CONTAINS}`} />
            <div style={{ width: pct(relCounts.IMPORTS, relCounts.total), background: "var(--secondary)" }} title={`IMPORTS: ${relCounts.IMPORTS}`} />
            <div style={{ width: pct(relCounts.CALLS, relCounts.total), background: "var(--primary)" }} title={`CALLS: ${relCounts.CALLS}`} />
            <div style={{ width: pct(relCounts.INSTANTIATES, relCounts.total), background: "var(--success)" }} title={`INSTANTIATES: ${relCounts.INSTANTIATES}`} />
          </div>
          <div className="seg-stats-4">
            <div>
              <div className="stat-label c-muted">CONTAINS</div>
              <div className="stat-val tabular-nums">{relCounts.CONTAINS.toLocaleString()}</div>
            </div>
            <div>
              <div className="stat-label c-secondary">IMPORTS</div>
              <div className="stat-val tabular-nums">{relCounts.IMPORTS.toLocaleString()}</div>
            </div>
            <div>
              <div className="stat-label c-primary">CALLS</div>
              <div className="stat-val tabular-nums">{relCounts.CALLS.toLocaleString()}</div>
            </div>
            <div>
              <div className="stat-label c-success">INSTANTIATES</div>
              <div className="stat-val tabular-nums">{relCounts.INSTANTIATES.toLocaleString()}</div>
            </div>
          </div>
        </article>
      </section>

      <div className="overview-detail-grid">
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2 className="section-title">Detected Packages ({packages.length})</h2>
              <p className="subcopy">
                Directories containing <code className="inline-code">__init__.py</code>
              </p>
            </div>
            <button type="button" className="btn-link" onClick={() => onNavigate("Graph")}>
              Explore in Graph →
            </button>
          </div>
          {packageRows.length > 0 ? (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Package</th>
                    <th className="text-right">Files</th>
                    <th className="text-right">Classes</th>
                    <th className="text-right">Functions</th>
                  </tr>
                </thead>
                <tbody className="mono">
                  {packageRows.map((pkg) => (
                    <tr key={pkg.name}>
                      <td>{pkg.name}</td>
                      <td className="text-right tabular-nums">{pkg.files}</td>
                      <td className="text-right tabular-nums">{pkg.classes}</td>
                      <td className="text-right tabular-nums">{pkg.functions}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="panel-pad">
              <p className="subcopy" style={{ margin: 0 }}>
                No Python packages with <code className="inline-code">__init__.py</code> were detected in this
                repository.
              </p>
            </div>
          )}
        </section>

        <div className="stack-md">
          <section className="panel">
            <div className="panel-header">
              <h2 className="section-title">Repository &amp; Baseline</h2>
              <button type="button" className="btn-link" disabled={busy} onClick={onRefresh}>
                {busy ? "Refreshing…" : "Refresh"}
              </button>
            </div>
            <dl className="kv-list">
              <div className="kv-row">
                <dt>Analysis ID</dt>
                <dd className="tabular-nums">{analysis.analysis_id}</dd>
              </div>
              <div className="kv-row">
                <dt>Status</dt>
                <dd>{analysis.status}</dd>
              </div>
              <div className="kv-row">
                <dt>Baseline Commit</dt>
                <dd className={analysis.commit_hash ? "c-primary" : "c-muted"} title={analysis.commit_hash ?? undefined}>
                  {analysis.commit_hash ? analysis.commit_hash.slice(0, 7) : "None (unversioned)"}
                </dd>
              </div>
              <div className="kv-row stacked">
                <dt>Repository Path</dt>
                <dd>{analysis.repository_path}</dd>
              </div>
            </dl>
          </section>

          <section className="panel">
            <div className="panel-header">
              <h2 className="section-title">Parse Diagnostics</h2>
              <span className={parseErrors.length > 0 ? "badge badge-amber" : "badge badge-neutral"}>
                {parseErrors.length} {parseErrors.length === 1 ? "SyntaxError" : "SyntaxErrors"}
              </span>
            </div>
            {parseErrors.length > 0 ? (
              <ul className="diag-list">
                {parseErrors.map((entry, idx) => (
                  <li className="diag-item" key={idx}>
                    <div className="mono c-text" style={{ fontSize: "12px" }}>
                      {entry[0]}
                    </div>
                    <div className="mono c-warning" style={{ fontSize: "12px" }}>
                      {entry[1] || "SyntaxError"}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="panel-pad">
                <p className="subcopy" style={{ margin: 0 }}>
                  All scanned Python files parsed without syntax errors.
                </p>
              </div>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
