import { Fragment, useMemo, useState } from "react";
import type { Entity, Impact, Relationship, Summary } from "../api";
import { buildImpactPathMap, type ReconstructedPath } from "../graph";
import { EmptyAnalysisState, type Screen } from "./Shell";

type ImpactViewProps = {
  analysis: Summary | null;
  entities: Entity[];
  relationships: Relationship[];
  selectedId: string;
  impact: Impact | null;
  busy: boolean;
  error: string;
  onSelectEntity: (id: string) => void;
  onRetry?: () => void;
  onNavigate: (screen: Screen) => void;
};

function relColorClass(relType: string): string {
  if (relType === "CALLS") return "c-primary";
  if (relType === "IMPORTS") return "c-secondary";
  if (relType === "INSTANTIATES") return "c-success";
  return "c-muted";
}

function entityBadgeClass(entityType: string): string {
  if (entityType === "class") return "badge badge-indigo";
  if (entityType === "function") return "badge badge-cyan";
  return "badge badge-neutral";
}

function explainDependent(
  path: ReconstructedPath | undefined,
  selectedName: string,
): string {
  if (!path || path.steps.length === 0) return "Dependency edge in backend graph";
  const first = path.steps[0];
  if (path.steps.length === 1) {
    if (first.relationshipType === "CALLS") return `Directly calls ${selectedName}`;
    if (first.relationshipType === "INSTANTIATES") return `Directly instantiates ${selectedName}`;
    if (first.relationshipType === "IMPORTS") return `Directly imports ${selectedName}`;
    return `Direct ${first.relationshipType.toLowerCase()}`;
  }
  return `Transitive via ${first.to.name}`;
}

export function ImpactView({
  analysis,
  entities,
  relationships,
  selectedId,
  impact,
  busy,
  error,
  onSelectEntity,
  onRetry,
  onNavigate,
}: ImpactViewProps) {
  const [filterText, setFilterText] = useState("");
  const [hopFilter, setHopFilter] = useState<"all" | "direct" | "indirect">("all");

  const selected = entities.find((e) => e.id === selectedId) ?? entities[0] ?? null;

  const dependentPaths = useMemo(() => {
    if (!selected) return new Map<string, ReconstructedPath>();
    return buildImpactPathMap(selected.id, entities, relationships, "dependents");
  }, [selected, entities, relationships]);

  const dependencyPaths = useMemo(() => {
    if (!selected) return new Map<string, ReconstructedPath>();
    return buildImpactPathMap(selected.id, entities, relationships, "dependencies");
  }, [selected, entities, relationships]);

  const downstreamRows = useMemo(() => {
    if (!impact) return [];
    const direct = impact.direct_dependents.map((entity) => ({
      entity,
      isDirect: true,
      path: dependentPaths.get(entity.id),
    }));
    const indirect = impact.indirect_dependents.map((entity) => ({
      entity,
      isDirect: false,
      path: dependentPaths.get(entity.id),
    }));

    const combined =
      hopFilter === "direct" ? direct : hopFilter === "indirect" ? indirect : [...direct, ...indirect];

    const q = filterText.trim().toLowerCase();
    if (!q) return combined;
    return combined.filter(({ entity, path }) => {
      const pathText = path
        ? path.steps.map((s) => `${s.from.name} ${s.relationshipType} ${s.to.name}`).join(" ")
        : "";
      return `${entity.name} ${entity.file_path} ${entity.entity_type} ${pathText}`
        .toLowerCase()
        .includes(q);
    });
  }, [impact, dependentPaths, hopFilter, filterText]);

  if (!analysis) {
    return (
      <main className="page-content">
        <EmptyAnalysisState onGoToRepo={() => onNavigate("Repository")} />
      </main>
    );
  }

  return (
    <main className="page-content">
      {error && (
        <div className="alert-error" role="alert">
          <div className="alert-error-body">
            <span>{error}</span>
          </div>
          {onRetry && (
            <button type="button" className="btn-danger-outline" onClick={onRetry}>
              Retry
            </button>
          )}
        </div>
      )}

      {/* Selected Entity & Controls */}
      <section className="panel panel-pad stack-md">
        <div className="impact-header-row">
          <div>
            {selected && (
              <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "4px" }}>
                <span className={entityBadgeClass(selected.entity_type)}>
                  {selected.entity_type.toUpperCase()}
                </span>
                <span className="subcopy" style={{ margin: 0 }}>
                  Selected entity · excludes <code className="inline-code">CONTAINS</code>
                </span>
              </div>
            )}
            <h1 className="headline-lg mono">
              {selected ? (
                <>
                  {selected.name}{" "}
                  <span className="c-muted" style={{ fontSize: "14px", fontWeight: 400 }}>
                    at {selected.file_path}:{selected.line_number}
                  </span>
                </>
              ) : (
                "No entity selected"
              )}
            </h1>
          </div>

          <div className="impact-controls">
            <label htmlFor="impact-entity" className="sr-only">
              Select entity
            </label>
            <select
              id="impact-entity"
              className="select-input"
              style={{ maxWidth: "320px" }}
              value={selected?.id ?? ""}
              onChange={(e) => onSelectEntity(e.target.value)}
            >
              {entities.map((entity) => (
                <option key={entity.id} value={entity.id}>
                  {entity.file_path} · {entity.name} ({entity.entity_type.toUpperCase()})
                </option>
              ))}
            </select>

            <label htmlFor="impact-search" className="sr-only">
              Filter entities or paths
            </label>
            <input
              id="impact-search"
              type="search"
              className="text-input"
              style={{ fontFamily: "var(--font-sans)", width: "200px" }}
              placeholder="Filter entities or paths…"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
            />

            <label htmlFor="impact-hops" className="sr-only">
              Filter by hop distance
            </label>
            <select
              id="impact-hops"
              className="select-input"
              style={{ fontFamily: "var(--font-sans)" }}
              value={hopFilter}
              onChange={(e) => setHopFilter(e.target.value as "all" | "direct" | "indirect")}
            >
              <option value="all">All hops (1 hop &amp; 2+ hops)</option>
              <option value="direct">Direct only (1 hop)</option>
              <option value="indirect">Indirect only (2+ hops)</option>
            </select>
          </div>
        </div>

        {/* 4-column directional summary */}
        <div className="impact-kpis">
          <div className="kpi-box">
            <div className="kpi-label c-primary">Direct Dependents</div>
            <div className="kpi-val tabular-nums">
              {impact ? impact.direct_dependents.length.toLocaleString() : "—"}
            </div>
            <div className="kpi-sub">1 hop downstream</div>
          </div>
          <div className="kpi-box">
            <div className="kpi-label c-secondary">Indirect Dependents</div>
            <div className="kpi-val tabular-nums">
              {impact ? impact.indirect_dependents.length.toLocaleString() : "—"}
            </div>
            <div className="kpi-sub">2+ hops downstream</div>
          </div>
          <div className="kpi-box">
            <div className="kpi-label c-muted">Direct Dependencies</div>
            <div className="kpi-val tabular-nums">
              {impact ? impact.direct_dependencies.length.toLocaleString() : "—"}
            </div>
            <div className="kpi-sub">1 hop upstream</div>
          </div>
          <div className="kpi-box">
            <div className="kpi-label c-muted">Indirect Dependencies</div>
            <div className="kpi-val tabular-nums">
              {impact ? impact.indirect_dependencies.length.toLocaleString() : "—"}
            </div>
            <div className="kpi-sub">2+ hops upstream</div>
          </div>
        </div>
      </section>

      {busy && (
        <div className="loading-box" role="status" aria-live="polite">
          <span className="section-title">Calculating impact report…</span>
          <div className="progress-track" aria-hidden="true">
            <div className="progress-bar" />
          </div>
        </div>
      )}

      {!busy && impact && (
        <>
          {/* Downstream Dependents Table */}
          <section className="panel">
            <div className="panel-header">
              <div>
                <h2 className="section-title">
                  Affected Downstream Dependents ({downstreamRows.length})
                </h2>
                <p className="subcopy">
                  Paths reconstructed client-side from full graph along{" "}
                  <code className="inline-code">IMPORTS</code>, <code className="inline-code">CALLS</code>, and{" "}
                  <code className="inline-code">INSTANTIATES</code>.
                </p>
              </div>
              <span className="mono c-muted" style={{ fontSize: "12px" }}>
                {impact.direct_dependents.length} direct (1 hop) · {impact.indirect_dependents.length} indirect (2+ hops)
              </span>
            </div>

            {downstreamRows.length > 0 ? (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Dependent Entity</th>
                      <th>Distance</th>
                      <th>Reconstructed Relationship Path</th>
                      <th>Why Affected</th>
                    </tr>
                  </thead>
                  <tbody>
                    {downstreamRows.map(({ entity, isDirect, path }) => (
                      <tr
                        key={entity.id}
                        className="clickable"
                        onClick={() => onSelectEntity(entity.id)}
                      >
                        <td className="mono" style={{ fontSize: "12px", fontWeight: 500 }}>
                          {entity.entity_type === "file"
                            ? `${entity.file_path} (FILE)`
                            : `${entity.file_path} · ${entity.name}`}
                        </td>
                        <td>
                          <span className={isDirect ? "badge badge-cyan" : "badge badge-indigo"}>
                            {isDirect ? "1 hop" : path ? `${path.hops} hops` : "2+ hops"}
                          </span>
                        </td>
                        <td>
                          {path ? (
                            <span className="path-chain">
                              {path.steps.map((step, idx) => (
                                <Fragment key={`${step.from.id}-${step.to.id}-${idx}`}>
                                  {idx === 0 && <span className="c-text">{step.from.name}</span>}
                                  <span className={relColorClass(step.relationshipType)}>
                                    {step.relationshipType}
                                  </span>
                                  <span className={idx === path.steps.length - 1 ? "c-text" : undefined}>
                                    {step.to.name}
                                  </span>
                                  {idx < path.steps.length - 1 && <span aria-hidden="true">→</span>}
                                </Fragment>
                              ))}
                            </span>
                          ) : (
                            <span className="c-muted mono" style={{ fontSize: "12px" }}>
                              {entity.name} → {selected?.name}
                            </span>
                          )}
                        </td>
                        <td className="c-muted">
                          {explainDependent(path, selected?.name ?? "selected entity")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="panel-pad">
                <p className="subcopy" style={{ margin: 0 }}>
                  {impact.direct_dependents.length + impact.indirect_dependents.length === 0
                    ? "No downstream entities reference this entity along IMPORTS, CALLS, or INSTANTIATES."
                    : "No dependents match the active search or hop filter."}
                </p>
              </div>
            )}
          </section>

          {/* Upstream Dependencies (1 hop & 2+ hops) */}
          <section className="two-col-grid">
            <article className="panel">
              <div className="panel-header">
                <h2 className="section-title">Direct Dependencies (1 hop)</h2>
                <span className="mono c-muted" style={{ fontSize: "12px" }}>
                  {impact.direct_dependencies.length} {impact.direct_dependencies.length === 1 ? "entity" : "entities"}
                </span>
              </div>
              {impact.direct_dependencies.length > 0 ? (
                <ul className="diag-list">
                  {impact.direct_dependencies.map((dep) => {
                    const p = dependencyPaths.get(dep.id);
                    const relType = p?.steps[0]?.relationshipType ?? "DEPENDS";
                    return (
                      <li key={dep.id} className="diag-item" style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                        <button
                          type="button"
                          className="btn-link mono"
                          style={{ fontSize: "12px", color: "var(--on-surface)", textAlign: "left" }}
                          onClick={() => onSelectEntity(dep.id)}
                        >
                          {dep.file_path} · {dep.name}
                        </button>
                        <span className={`mono ${relColorClass(relType)}`} style={{ fontSize: "12px" }}>
                          {relType}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="panel-pad">
                  <p className="subcopy" style={{ margin: 0 }}>
                    No direct upstream dependencies.
                  </p>
                </div>
              )}
            </article>

            <article className="panel">
              <div className="panel-header">
                <h2 className="section-title">Indirect Dependencies (2+ hops)</h2>
                <span className="mono c-muted" style={{ fontSize: "12px" }}>
                  {impact.indirect_dependencies.length} {impact.indirect_dependencies.length === 1 ? "entity" : "entities"}
                </span>
              </div>
              {impact.indirect_dependencies.length > 0 ? (
                <ul className="diag-list">
                  {impact.indirect_dependencies.map((dep) => {
                    const p = dependencyPaths.get(dep.id);
                    const viaName =
                      p && p.steps.length >= 2 ? p.steps[p.steps.length - 1].from.name : null;
                    return (
                      <li key={dep.id} className="diag-item" style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                        <button
                          type="button"
                          className="btn-link mono"
                          style={{ fontSize: "12px", color: "var(--on-surface)", textAlign: "left" }}
                          onClick={() => onSelectEntity(dep.id)}
                        >
                          {dep.file_path} · {dep.name}
                        </button>
                        <span className="mono c-muted" style={{ fontSize: "12px" }}>
                          {viaName ? `via ${viaName}` : `${p?.hops ?? "2+"} hops`}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="panel-pad">
                  <p className="subcopy" style={{ margin: 0 }}>
                    No transitive upstream dependencies.
                  </p>
                </div>
              )}
            </article>
          </section>
        </>
      )}
    </main>
  );
}
