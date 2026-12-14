import { useMemo, type FormEvent } from "react";
import type { Entity, GitImpact, Relationship, Summary } from "../api";
import { mapGitDependentOrigins, summarizeGitChanges } from "../graph";
import { EmptyAnalysisState, type Screen } from "./Shell";

type GitChangesViewProps = {
  analysis: Summary | null;
  entities: Entity[];
  relationships: Relationship[];
  baseRef: string;
  targetRef: string;
  onChangeBaseRef: (value: string) => void;
  onChangeTargetRef: (value: string) => void;
  onCompare: (event?: FormEvent) => void;
  gitImpact: GitImpact | null;
  busy: boolean;
  error: string;
  onSelectEntityForImpact: (id: string) => void;
  onNavigate: (screen: Screen) => void;
};

function statusBadgeClass(changeType: string): string {
  switch (changeType.toLowerCase()) {
    case "modified":
      return "badge badge-indigo";
    case "deleted":
      return "badge badge-error";
    case "added":
      return "badge badge-amber";
    default:
      return "badge badge-neutral";
  }
}

function isNonRootError(message: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes("not a git repository") || lower.includes("no saved commit hash");
}

export function GitChangesView({
  analysis,
  entities,
  relationships,
  baseRef,
  targetRef,
  onChangeBaseRef,
  onChangeTargetRef,
  onCompare,
  gitImpact,
  busy,
  error,
  onSelectEntityForImpact,
  onNavigate,
}: GitChangesViewProps) {
  const dependentOrigins = useMemo(() => {
    if (!gitImpact) return new Map<string, { hops: number; mappedEntity: Entity }>();
    return mapGitDependentOrigins(gitImpact.mapped_entities, entities, relationships);
  }, [gitImpact, entities, relationships]);

  if (!analysis) {
    return (
      <main className="page-content">
        <EmptyAnalysisState onGoToRepo={() => onNavigate("Repository")} />
      </main>
    );
  }

  const shortBaseline = analysis.commit_hash ? analysis.commit_hash.slice(0, 7) : null;
  const effectiveBaseLabel = baseRef.trim() || shortBaseline || "Saved baseline";
  const effectiveTargetLabel = targetRef.trim() || "WORKING_TREE";

  const mappedByFile = new Map<string, Entity[]>();
  if (gitImpact) {
    for (const entity of gitImpact.mapped_entities) {
      const list = mappedByFile.get(entity.file_path) ?? [];
      list.push(entity);
      mappedByFile.set(entity.file_path, list);
    }
  }

  const { mappedFilesCount, unmappedFilesCount } = gitImpact
    ? summarizeGitChanges(gitImpact.changes, gitImpact.mapped_entities)
    : { mappedFilesCount: 0, unmappedFilesCount: 0 };

  return (
    <main className="page-content">
      <section className="page-header">
        <div>
          <h1 className="display-title">Git changes &amp; affected entities</h1>
          <p className="subtitle">
            Maps changed files between Git references to baseline entities at file level, then lists potentially
            affected dependents.
          </p>
        </div>
      </section>

      <form className="panel panel-pad" onSubmit={onCompare}>
        <div className="ref-bar-grid">
          <div className="field-stack">
            <label htmlFor="base-ref" className="field-label">
              Base Reference
            </label>
            <input
              id="base-ref"
              type="text"
              className="text-input"
              value={baseRef}
              onChange={(e) => onChangeBaseRef(e.target.value)}
              placeholder={shortBaseline ? `${shortBaseline} (saved baseline)` : "Saved analysis commit"}
            />
          </div>

          <div className="field-stack">
            <label htmlFor="target-ref" className="field-label">
              Target Reference
            </label>
            <input
              id="target-ref"
              type="text"
              className="text-input"
              value={targetRef}
              onChange={(e) => onChangeTargetRef(e.target.value)}
              placeholder="WORKING_TREE (default)"
            />
          </div>

          <button type="submit" className="btn-primary" disabled={busy}>
            {busy ? "Comparing…" : "Compare changes"}
          </button>
        </div>
      </form>

      {/* Non-root / missing baseline notice */}
      {!analysis.commit_hash && !error && !gitImpact && (
        <section className="panel panel-pad stack-md" style={{ textAlign: "center" }}>
          <h2 className="headline-md c-warning">Git repository root required</h2>
          <p className="subcopy" style={{ maxWidth: "62ch", margin: "0 auto" }}>
            No Git baseline commit was recorded for this analysis—either the directory is not a Git repository or it is
            a subdirectory inside another Git repository. Git Impact requires the analyzed directory to be a Git
            repository root.
          </p>
        </section>
      )}

      {error && isNonRootError(error) && (
        <section className="alert-warning" role="alert">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" className="c-warning" style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true">
            <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
            <path d="M12 9v4" />
            <path d="M12 17h.01" />
          </svg>
          <div>
            <div className="section-title" style={{ color: "var(--on-warning-container)" }}>
              Git Impact unavailable
            </div>
            <p className="subcopy" style={{ color: "var(--on-warning-container)", marginTop: "4px" }}>
              {error}
            </p>
          </div>
        </section>
      )}

      {error && !isNonRootError(error) && (
        <section className="alert-error" role="alert">
          <div className="alert-error-body">
            <span>{error}</span>
          </div>
        </section>
      )}

      {/* Clean state */}
      {!busy && gitImpact && gitImpact.changes.length === 0 && (
        <section className="panel panel-pad" style={{ textAlign: "center" }}>
          <h2 className="headline-md">
            No changes between {effectiveBaseLabel} and {effectiveTargetLabel}
          </h2>
          <p className="subcopy" style={{ margin: "6px auto 0" }}>
            The working tree or target reference contains no added, modified, deleted, or renamed files relative to{" "}
            <code className="inline-code">{effectiveBaseLabel}</code>.
          </p>
        </section>
      )}

      {/* Unmapped only state (e.g. only ADDED files or non-Python files) */}
      {!busy && gitImpact && gitImpact.changes.length > 0 && gitImpact.mapped_entities.length === 0 && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2 className="section-title">Changed Files ({gitImpact.changes.length})</h2>
              <p className="subcopy">No baseline Python entities matched the changed paths.</p>
            </div>
            <span className="badge badge-amber">UNMAPPED</span>
          </div>
          <div>
            {gitImpact.changes.map((change, idx) => (
              <div className="change-item unmapped" key={`${change.path}-${idx}`}>
                <div className="change-item-head">
                  <span className="mono" style={{ fontSize: "13px" }}>
                    {change.old_path ? `${change.old_path} → ${change.path}` : change.path}
                  </span>
                  <span className={statusBadgeClass(change.change_type)}>
                    {change.change_type.toUpperCase()} · UNMAPPED
                  </span>
                </div>
                <p className="subcopy" style={{ margin: 0 }}>
                  {change.change_type === "added"
                    ? `Newly added file — no baseline entities existed in ${effectiveBaseLabel} to map.`
                    : "No baseline Python entities in the analyzed graph belong to this file path."}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Changed + mapped baseline entities */}
      {!busy && gitImpact && gitImpact.changes.length > 0 && gitImpact.mapped_entities.length > 0 && (
        <div className="git-split">
          <section className="panel">
            <div className="panel-header">
              <div>
                <h2 className="section-title">Changed Files ({gitImpact.changes.length})</h2>
                <p className="subcopy">
                  File-level mapping to baseline <code className="inline-code">{effectiveBaseLabel}</code>
                </p>
              </div>
              <span className="mono c-muted" style={{ fontSize: "12px" }}>
                {mappedFilesCount} mapped · {unmappedFilesCount} unmapped
              </span>
            </div>

            <div>
              {gitImpact.changes.map((change, idx) => {
                const lookupPath =
                  change.change_type === "renamed" && change.old_path ? change.old_path : change.path;
                const matched = mappedByFile.get(lookupPath) ?? [];
                const isAdded = change.change_type === "added";
                const isDeleted = change.change_type === "deleted";

                return (
                  <div
                    className={isAdded ? "change-item unmapped" : "change-item"}
                    key={`${change.path}-${idx}`}
                  >
                    <div className="change-item-head">
                      <span className="mono c-text" style={{ fontSize: "13px", wordBreak: "break-all" }}>
                        {change.old_path ? `${change.old_path} → ${change.path}` : change.path}
                      </span>
                      <span className={statusBadgeClass(change.change_type)}>
                        {change.change_type.toUpperCase()}
                      </span>
                    </div>

                    {isAdded ? (
                      <p className="subcopy" style={{ margin: 0 }}>
                        Newly added file — no baseline entities exist in{" "}
                        <code className="inline-code">{effectiveBaseLabel}</code> to map.
                      </p>
                    ) : matched.length > 0 ? (
                      <div className="chip-list">
                        {matched.map((entity) => (
                          <button
                            key={entity.id}
                            type="button"
                            className={isDeleted ? "entity-chip error" : "entity-chip"}
                            style={{ cursor: "pointer" }}
                            onClick={() => onSelectEntityForImpact(entity.id)}
                          >
                            {entity.name} ({entity.entity_type.toUpperCase()})
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="subcopy" style={{ margin: 0 }}>
                        No Python entities in the baseline graph belong to this path.
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          <section className="panel">
            <div className="panel-header">
              <div>
                <h2 className="section-title">
                  Potentially Affected Dependents ({gitImpact.potentially_affected_dependents.length})
                </h2>
                <p className="subcopy">Entities referencing mapped baseline entities.</p>
              </div>
              <button type="button" className="btn-link" onClick={() => onNavigate("Impact")}>
                Open Impact →
              </button>
            </div>

            {gitImpact.potentially_affected_dependents.length > 0 ? (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Affected Entity</th>
                      <th>Distance</th>
                      <th>Mapped Entity</th>
                    </tr>
                  </thead>
                  <tbody className="mono">
                    {gitImpact.potentially_affected_dependents.map((dep) => {
                      const origin = dependentOrigins.get(dep.id);
                      const isDirect = origin ? origin.hops === 1 : false;
                      return (
                        <tr
                          key={dep.id}
                          className="clickable"
                          onClick={() => onSelectEntityForImpact(dep.id)}
                        >
                          <td style={{ fontSize: "12px" }}>
                            {dep.entity_type === "file" ? dep.file_path : dep.name}
                          </td>
                          <td className={isDirect ? "c-primary" : "c-secondary"} style={{ fontSize: "12px" }}>
                            {origin ? (isDirect ? "1 hop" : `${origin.hops} hops`) : "dependent"}
                          </td>
                          <td className="c-muted" style={{ fontSize: "12px" }}>
                            {origin ? origin.mappedEntity.name : "Mapped baseline"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="panel-pad">
                <p className="subcopy" style={{ margin: 0 }}>
                  No baseline dependents reference the mapped entities along IMPORTS, CALLS, or INSTANTIATES.
                </p>
              </div>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
