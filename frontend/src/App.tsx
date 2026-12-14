import { Suspense, lazy, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { api, type Entity, type GitImpact, type Impact, type Relationship, type Summary } from "./api";
import { GitChangesView } from "./components/GitChangesView";
import { ImpactView } from "./components/ImpactView";
import { OverviewView } from "./components/OverviewView";
import { RepositoryView } from "./components/RepositoryView";
import { Shell, type Screen } from "./components/Shell";
import {
  clearWorkspaceSession,
  loadWorkspaceSession,
  resolveEntitySelection,
  saveWorkspaceSession,
} from "./session";

const GraphPrototypeView = lazy(() => import("./components/GraphPrototypeView"));

function GraphLoadingFallback({ focusMode }: { focusMode: boolean }) {
  return (
    <main className={focusMode ? "proto-workspace focus-mode" : "proto-workspace"}>
      <div className="proto-loading-stage" role="status" aria-live="polite">
        <div className="loading-box proto-loading-card">
          <div className="proto-loading-header">
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="var(--primary)"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="animate-spin"
              aria-hidden="true"
            >
              <path d="M21 12a9 9 0 1 1-6.219-8.56" />
            </svg>
            <span className="proto-loading-title">Loading Graph workspace</span>
          </div>
          <p className="proto-loading-copy">
            Preparing interactive graph layout modules on demand.
          </p>
          <div className="progress-track" aria-hidden="true">
            <div className="progress-bar" />
          </div>
        </div>
      </div>
    </main>
  );
}

export default function App() {
  const [screen, setScreen] = useState<Screen>("Repository");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  const [repoPath, setRepoPath] = useState("");
  const [analysis, setAnalysis] = useState<Summary | null>(null);
  const [entities, setEntities] = useState<Entity[]>([]);
  const [relationships, setRelationships] = useState<Relationship[]>([]);

  const [selectedId, setSelectedId] = useState("");
  const [graphSelectedId, setGraphSelectedId] = useState("");
  const [impact, setImpact] = useState<Impact | null>(null);
  const [impactBusy, setImpactBusy] = useState(false);

  const [gitImpact, setGitImpact] = useState<GitImpact | null>(null);
  const [baseRef, setBaseRef] = useState("");
  const [targetRef, setTargetRef] = useState("");

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [graphFocusMode, setGraphFocusMode] = useState(false);
  const [impactRetrySeq, setImpactRetrySeq] = useState(0);
  const analyzeSeqRef = useRef(0);

  const orderedEntities = useMemo(
    () =>
      [...entities].sort(
        (a, b) => a.file_path.localeCompare(b.file_path) || a.line_number - b.line_number,
      ),
    [entities],
  );

  // Restore active analysis session after page refresh (F5) if still available in backend DB
  useEffect(() => {
    const saved = loadWorkspaceSession();
    if (!saved) return;

    let cancelled = false;
    setBusy(true);

    Promise.all([
      api.summary(saved.analysisId),
      api.entities(saved.analysisId),
      api.relationships(saved.analysisId),
    ])
      .then(([summaryDetails, entityRows, relationshipRows]) => {
        if (cancelled) return;
        const sorted = [...entityRows].sort(
          (a, b) => a.file_path.localeCompare(b.file_path) || a.line_number - b.line_number,
        );
        const fallbackImpactEntity =
          sorted.find((e) => e.entity_type === "class" || e.entity_type === "function") ??
          sorted[0];
        const validImpactId =
          resolveEntitySelection(saved.selectedId, entityRows) || fallbackImpactEntity?.id || "";
        const validGraphId = resolveEntitySelection(saved.graphSelectedId, entityRows);

        setRepoPath(saved.repoPath || summaryDetails.repository_path);
        setAnalysis(summaryDetails);
        setEntities(entityRows);
        setRelationships(relationshipRows);
        setSelectedId(validImpactId);
        setGraphSelectedId(validGraphId);
        setScreen(saved.screen);
      })
      .catch(() => {
        if (!cancelled) {
          clearWorkspaceSession();
        }
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Persist active analysis metadata for browser reloads without altering backend storage
  useEffect(() => {
    if (!analysis) return;
    saveWorkspaceSession({
      analysisId: analysis.analysis_id,
      repoPath,
      screen,
      selectedId,
      graphSelectedId,
    });
  }, [analysis, repoPath, screen, selectedId, graphSelectedId]);

  // Keep Impact report synchronized when user lands on Impact or changes selected entity
  useEffect(() => {
    let cancelled = false;
    if (!analysis || !selectedId || screen !== "Impact") return;

    if (impact && impact.selected_entity.id === selectedId) return;

    setImpactBusy(true);
    setError("");
    api
      .impact(analysis.analysis_id, selectedId)
      .then((report) => {
        if (!cancelled) setImpact(report);
      })
      .catch((reason) => {
        if (!cancelled) setError((reason as Error).message);
      })
      .finally(() => {
        if (!cancelled) setImpactBusy(false);
      });

    return () => {
      cancelled = true;
    };
  }, [analysis, selectedId, screen, impact, impactRetrySeq]);

  async function runAnalyze() {
    const trimmed = repoPath.trim();
    if (!trimmed) return;
    const reqId = ++analyzeSeqRef.current;
    setBusy(true);
    setError("");

    try {
      const created = await api.analyze(trimmed);
      // Re-fetch GET /analysis/{id} because POST /analyze omits parse_errors and packages
      const [summaryDetails, entityRows, relationshipRows] = await Promise.all([
        api.summary(created.analysis_id),
        api.entities(created.analysis_id),
        api.relationships(created.analysis_id),
      ]);

      if (analyzeSeqRef.current !== reqId) return;

      const sorted = [...entityRows].sort(
        (a, b) => a.file_path.localeCompare(b.file_path) || a.line_number - b.line_number,
      );
      const preferred =
        sorted.find((e) => e.entity_type === "class" || e.entity_type === "function") ?? sorted[0];

      setImpact(null);
      setGitImpact(null);
      setBaseRef("");
      setTargetRef("");
      setGraphSelectedId("");
      setAnalysis(summaryDetails);
      setEntities(entityRows);
      setRelationships(relationshipRows);
      setSelectedId(preferred?.id ?? "");
      setScreen("Overview");
    } catch (reason) {
      if (analyzeSeqRef.current === reqId) {
        setError((reason as Error).message);
      }
    } finally {
      if (analyzeSeqRef.current === reqId) {
        setBusy(false);
      }
    }
  }

  function handleAnalyzeSubmit(event: FormEvent) {
    event.preventDefault();
    void runAnalyze();
  }

  async function refreshSummary() {
    if (!analysis) return;
    setBusy(true);
    setError("");
    try {
      setAnalysis(await api.summary(analysis.analysis_id));
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function selectEntityForImpact(id: string) {
    setSelectedId(id);
    setImpact(null);
    setError("");
    setScreen("Impact");
  }

  async function handleCompareGit(event?: FormEvent) {
    if (event) event.preventDefault();
    if (!analysis) return;
    setBusy(true);
    setError("");
    setGitImpact(null);

    try {
      const report = await api.gitImpact(
        analysis.analysis_id,
        baseRef.trim() || null,
        targetRef.trim() || null,
      );
      setGitImpact(report);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function navigateTo(nextScreen: Screen) {
    setError("");
    if (nextScreen !== "Graph") {
      setGraphFocusMode(false);
    }
    setScreen(nextScreen);
  }

  return (
    <Shell
      screen={screen}
      onSelectScreen={navigateTo}
      collapsed={sidebarCollapsed}
      onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
      focusMode={screen === "Graph" && graphFocusMode}
      analysis={analysis}
      edgeCount={relationships.length}
    >
      {screen === "Repository" && (
        <RepositoryView
          repoPath={repoPath}
          onChangePath={(value) => {
            setRepoPath(value);
            if (error) setError("");
          }}
          onSubmit={handleAnalyzeSubmit}
          onRetry={() => void runAnalyze()}
          busy={busy}
          error={error}
        />
      )}

      {screen === "Overview" && (
        <OverviewView
          key={analysis?.analysis_id ?? "empty"}
          analysis={analysis}
          entities={entities}
          relationships={relationships}
          busy={busy}
          error={error}
          onRefresh={() => void refreshSummary()}
          onNavigate={navigateTo}
        />
      )}

      {screen === "Graph" && (
        <Suspense fallback={<GraphLoadingFallback focusMode={graphFocusMode} />}>
          <GraphPrototypeView
            analysis={analysis}
            entities={orderedEntities}
            relationships={relationships}
            selectedId={graphSelectedId}
            focusMode={graphFocusMode}
            onToggleFocusMode={(next) =>
              setGraphFocusMode((prev) => (typeof next === "boolean" ? next : !prev))
            }
            onSelectEntity={(id) => {
              setGraphSelectedId(id);
            }}
            onInspectImpact={selectEntityForImpact}
            onNavigate={navigateTo}
          />
        </Suspense>
      )}

      {screen === "Impact" && (
        <ImpactView
          key={analysis?.analysis_id ?? "empty"}
          analysis={analysis}
          entities={orderedEntities}
          relationships={relationships}
          selectedId={selectedId}
          impact={impact}
          busy={impactBusy}
          error={error}
          onSelectEntity={(id) => {
            setSelectedId(id);
            setImpact(null);
            setError("");
          }}
          onRetry={() => {
            setImpact(null);
            setError("");
            setImpactRetrySeq((n) => n + 1);
          }}
          onNavigate={navigateTo}
        />
      )}

      {screen === "Git Changes" && (
        <GitChangesView
          key={analysis?.analysis_id ?? "empty"}
          analysis={analysis}
          entities={entities}
          relationships={relationships}
          baseRef={baseRef}
          targetRef={targetRef}
          onChangeBaseRef={setBaseRef}
          onChangeTargetRef={setTargetRef}
          onCompare={handleCompareGit}
          gitImpact={gitImpact}
          busy={busy}
          error={error}
          onSelectEntityForImpact={selectEntityForImpact}
          onNavigate={navigateTo}
        />
      )}
    </Shell>
  );
}
