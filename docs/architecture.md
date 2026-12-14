# Tracegraph Architecture

Tracegraph is structured as a modular static-analysis pipeline paired with a FastAPI persistence layer and an interactive React/Cytoscape workspace. Every stage preserves deterministic identifiers and avoids executing inspected repository code.

---

## System Architecture

```mermaid
flowchart TB
    subgraph Client["Frontend Workspace (React 18 + TypeScript + Vite)"]
        Shell["Shell & Navigation\nRepository · Overview · Graph · Impact · Git Changes"]
        Session["Session Store\nfrontend/src/session.ts"]
        GraphUI["Lazy-Loaded Cytoscape Workspace\nGraphPrototypeView + ELK / fCoSE"]
        Shell --> GraphUI
        Shell --> Session
    end

    subgraph Proxy["HTTP Boundary"]
        ViteDev["Vite Dev Proxy (/api -> :8000)"]
        NginxProd["Nginx Container (:3000 -> /api -> backend:8000)\nSecurity Headers"]
    end

    subgraph Backend["FastAPI Backend (app/main.py, app/api/)"]
        Router["API Router & Validation\napp/api/router.py"]
        Engine["Analysis Orchestrator\napp/analysis/engine.py"]
        Scanner["Repository Scanner\napp/scanner/repository.py"]
        Parser["AST Parser & Resolvers\napp/parser/"]
        Graph["In-Memory DependencyGraph\napp/graph/dependency_graph.py"]
        Impact["Impact Engine\napp/analysis/impact.py"]
        Git["GitProvider & Git Impact\napp/git/ + app/analysis/git_impact.py"]
        DBLayer["SQLAlchemy Repository & Migrations\napp/db/"]
    end

    Storage[("SQLite (nexus.db) / PostgreSQL")]
    TargetRepo[("Target Python Repository\n(.py files + optional .git)")]

    Client --> Proxy --> Router
    Router --> Engine
    Engine --> Scanner --> TargetRepo
    Scanner --> Parser --> Graph
    Router --> DBLayer --> Storage
    DBLayer -. Hydrate Graph .-> Graph
    Graph --> Impact --> Router
    Graph --> GitImpact["Git Impact Engine"]
    Git --> TargetRepo
    Router --> Git
```

---

## 1. Frontend Architecture

The frontend (`frontend/`) is a Vite-bundled React 18 + TypeScript application:

- **Application Shell (`frontend/src/App.tsx`, `frontend/src/components/Shell.tsx`)**: Coordinates the five workspace screens — `Repository`, `Overview`, `Graph`, `Impact`, and `Git Changes` — using shared dark-graphite design tokens (`frontend/src/styles/` and `frontend/src/style.css`).
- **Workspace Session Persistence (`frontend/src/session.ts`)**: Stores the active analysis ID, repository path, and entity selection in browser storage so refreshing the page restores the workspace without falling back to an empty state. Stale entity selections are dropped cleanly when switching repositories.
- **Lazy-Loaded Graph Workspace (`frontend/src/components/GraphPrototypeView.tsx`, `frontend/src/components/graphPrototypeHelpers.ts`)**:
  - Split from the main bundle via `React.lazy()` and `Suspense` in `App.tsx` with Vite `manualChunks` in `frontend/vite.config.ts` isolating `cytoscape`, `elkjs` / `cytoscape-elk`, and `cytoscape-fcose` into on-demand chunks.
  - Supports **ELK Layered** (Left-Right default, Top-Down alternative) and **fCoSE** force-directed layouts, browsable full-repository entity selection (`FILE`, `CLASS`, `FUNCTION`), 1-hop / 2-hop neighbourhood modes, ownership-aware incremental branch expansion and collapse, node pinning, directed Path-to-Target highlighting, relationship-type filtering (`CONTAINS`, `IMPORTS`, `CALLS`, `INSTANTIATES`), minimap, and Full Canvas focus mode.
  - Legacy SVG fallback (`frontend/src/components/GraphView.tsx`) remains unrouted as reference code.
- **Impact & Git Views (`frontend/src/components/ImpactView.tsx`, `frontend/src/components/GitChangesView.tsx`, `frontend/src/graph.ts`)**:
  - `ImpactView` displays backend-computed direct/indirect dependencies and dependents alongside client-side cycle-safe BFS shortest path reconstruction (`frontend/src/graph.ts`), excluding `CONTAINS` from impact propagation.
  - `GitChangesView` compares working-tree modifications or explicit Git refs against the analysis baseline, distinguishing mapped baseline files, unmapped added/non-Python files, and downstream affected entities.
- **Browser API Routing**: Calls `/api/...`; `frontend/vite.config.ts` proxies `/api` to `http://127.0.0.1:8000` during local dev, while `frontend/nginx.conf` proxies `/api/` to `http://backend:8000/` in Docker and sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: strict-origin-when-cross-origin`.

---

## 2. FastAPI Backend

- **Startup & Logging (`app/main.py`)**: Initializes structured Python logging (`TRACEGRAPH_LOG_LEVEL`, defaulting to `INFO`), runs `init_db()` on lifespan/startup to ensure database tables and incremental migrations exist, and mounts the router with CORS configured for local origins.
- **Routing & Error Handling (`app/api/router.py`, `app/api/schemas.py`, `app/api/deps.py`)**:
  - Exposes `/health`, `/analyze`, `/analysis/{analysis_id}`, `/analysis/{analysis_id}/entities`, `/analysis/{analysis_id}/relationships`, `/analysis/{analysis_id}/impact`, and `/analysis/{analysis_id}/git-impact`.
  - Validates repository access paths with `_validate_repo_or_400`, rejects Git option-like/control-character refs via `GitProvider.validate_ref`, preserves clear HTTP `400`/`404` domain validation messages, logs full tracebacks server-side via `logger.exception(...)`, and returns generic HTTP `500` error responses without leaking internal paths or stack traces.

---

## 3. Repository Scanner & Security Boundary

- **Location**: `app/scanner/repository.py`
- **Path & Boundary Validation (`validate_repository_path`)**:
  - Reads optional `TRACEGRAPH_ALLOWED_ROOT` (set to `/workspace` in Docker Compose).
  - Resolves both the allowed root and user-supplied path via `Path.resolve()`.
  - Checks root containment *before* reporting missing-directory details so callers cannot probe host paths outside the boundary.
  - Detects and rejects symlinks whose targets resolve outside `TRACEGRAPH_ALLOWED_ROOT`, and skips individual symlinks inside a repository if they resolve outside the repository root.
- **Package & Source-Root Discovery**:
  - Recursively walks `.py` files (returning deterministic sorted paths) and recognizes conventional `src/` layouts when `src` contains subdirectories without `src/__init__.py`.

---

## 4. AST Parser & Symbol Resolution

- **Location**: `app/parser/` (`core.py`, `entity_extractor.py`, `import_resolver.py`, `call_resolver.py`, `utils.py`) and `app/analysis/engine.py`
- **Fault-Tolerant Parsing**: `analyze_repository()` reads files without executing them and catches `(SyntaxError, UnicodeDecodeError, OSError)` per file, appending diagnostics to `parse_errors` instead of aborting the scan.
- **Entity Extraction**: Produces immutable `Entity` instances (`FILE`, `CLASS`, `FUNCTION`) with deterministic POSIX path IDs.
- **Import & Call Resolution**:
  - Builds module maps honoring both flat repository layouts and `src/` source roots.
  - Resolves absolute imports, import aliases, and multi-level relative `ast.ImportFrom` statements (`node.level`, `node.module`, including `__init__.py` package contexts).
  - Resolves `CALLS` (same-file calls, imported functions, `module.func()`, `self.method()`) and `INSTANTIATES` (class constructor calls) using function scope stacks.
  - **Fail-Closed Ambiguity Policy**: Third-party libraries and ambiguous dynamic calls/imports produce no guessed edge (`app/models/unresolved.py`).

---

## 5. Entity & Relationship Models

- **Entities (`app/models/entity.py`)**:
  - `file:{relative/path.py}` (`FILE`)
  - `class:{relative/path.py}:{name}:{lineno}` (`CLASS`)
  - `function:{relative/path.py}:{name}:{lineno}` (`FUNCTION`)
- **Relationships (`app/models/relationship.py`)**:
  - `CONTAINS`: Structural ownership (`FILE` → `CLASS`/`FUNCTION`, `CLASS` → `FUNCTION`, nested functions).
  - `IMPORTS`: File → locally resolved `.py` file.
  - `CALLS`: Function/method → target function/method.
  - `INSTANTIATES`: Function/method → target class constructor.
  - `DEPENDENCY_RELATIONSHIP_TYPES = frozenset({IMPORTS, CALLS, INSTANTIATES})` defines which edges carry dependency/impact propagation.

---

## 6. Dependency Graph & Impact Analysis

- **Graph Structure (`app/graph/dependency_graph.py`)**:
  - Stores deduplicated nodes (`_nodes`), ordered adjacency lists (`_forward`, `_reverse`), and edge list (`_edges`).
  - `direct_dependencies`, `indirect_dependencies`, `direct_dependents`, and `indirect_dependents` filter exclusively to `DEPENDENCY_RELATIONSHIP_TYPES` (`IMPORTS`, `CALLS`, `INSTANTIATES`), keeping `CONTAINS` visible for structural rendering without turning files or classes into false runtime dependents of their own methods.
  - Traversals (`bfs` / `dfs`) mark nodes visited prior to expanding neighbors so cyclic imports and mutual recursion terminate safely without duplicates.
- **Impact Engine (`app/analysis/impact.py`, `app/analysis/builder.py`)**:
  - `analyze_impact(graph, entity_id, algorithm="bfs")` computes direct (1-hop) vs indirect (2+ hop) forward dependencies and reverse dependents for any selected entity.

---

## 7. Git Integration & Change Impact

- **Subprocess Hardening (`app/git/provider.py`)**:
  - Invokes `git` with `shell=False` and `GIT_SUBPROCESS_TIMEOUT_SECONDS = 30`, mapping timeouts and OS execution errors cleanly to `GitError`.
  - Distinguishes true repository roots from nested subdirectories via `git rev-parse --show-prefix` (rejecting parent-repo baseline inheritance for subdirectories).
  - Checks dirty working trees via `git status --porcelain=v1 -z --untracked-files=all`, rejecting uncommitted `.py` file changes (staged, modified, deleted, untracked, or renamed/copied) while permitting unrelated non-Python edits.
  - Validates user-supplied `base_ref` and `target_ref` (`GitProvider.validate_ref`), uses `--end-of-options`, and parses NUL-delimited `git diff --name-status -z`.
- **Docker Container Compatibility (`Dockerfile`)**:
  - Configures `core.autocrlf true` (preventing CRLF/LF false dirty status on Windows host mounts) and restricts `safe.directory` strictly to `'/workspace/*'` so the non-root `tracegraph` user can inspect bind-mounted repositories without disabling Git ownership checks globally.
- **Change Mapping (`app/analysis/git_impact.py`)**:
  - Maps `MODIFIED`, `DELETED`, and `RENAMED` (`old_path`) files at file granularity to all baseline entities defined in those files, unions downstream `analyze_impact` dependents, and lists `ADDED` files without fabricating baseline entities.

---

## 8. Database Persistence

- **Engines (`app/db/database.py`)**: Uses SQLAlchemy 2.0 driven by `DATABASE_URL` (`sqlite:///./nexus.db` locally, `sqlite:////app/data/nexus.db` on the `tracegraph_data` Docker volume, or PostgreSQL via `psycopg`).
- **ORM Schema & Timezones (`app/db/models.py`)**: Stores `AnalysisRecord` (including timezone-aware UTC `created_at`, `packages`, `parse_errors`, `commit_hash`), `EntityRecord`, and `RelationshipRecord`.
- **Efficient Reads & Safe Migrations (`app/db/repository.py`, `app/db/migrations.py`)**:
  - `get_analysis_summary` uses SQL `COUNT(*)` (`count_entities`, `count_relationships`) rather than loading full entity/relationship tables.
  - When computing `/impact` or `/git-impact`, persisted entities and relationships hydrate back into an in-memory `DependencyGraph`, keeping graph traversal logic decoupled from SQL recursive CTEs.
  - `init_db()` applies idempotent schema migrations (such as adding `commit_hash`) without destroying existing records.

---

## 9. Playwright E2E & GitHub Actions CI

- **Playwright (`frontend/playwright.config.ts`, `frontend/e2e/tracegraph.spec.ts`)**:
  - Runs 6 end-to-end Chromium specs against temporary Python Git fixtures (`frontend/e2e/fixtures/gitRepo.ts`).
  - Automatically starts an isolated FastAPI server (`127.0.0.1:8100`, temporary SQLite DB) and Vite server (`127.0.0.1:4173`) with `workers: 1`, screenshots on failure, traces on failure/retry, and HTML reporting.
- **GitHub Actions (`.github/workflows/ci.yml`)**:
  - Triggers on `push` and `pull_request` to `main`.
  - Runs three jobs: `backend` (Python 3.11 + `pytest -v`), `frontend` (Node 20 + `npm ci`, `npm test`, `npm run build`), and `e2e` (`needs: [backend, frontend]`, Ubuntu + Chromium Playwright E2E with `if: always()` artifact upload for `frontend/playwright-report/` and `frontend/test-results/`).

---

## Key Design Decisions & Static-Analysis Trade-offs

1. **No Execution of Target Code**: Pure AST analysis guarantees arbitrary code inside analyzed repositories cannot execute during scanning, at the cost of omitting runtime constructs (`importlib`, `getattr`, monkey-patching, dynamic callbacks).
2. **In-Memory Graph Hydration vs SQL Graph Queries**: Persisting normalized rows in SQLite/PostgreSQL and hydrating `DependencyGraph` in Python keeps traversal identical across CLI, SQLite, PostgreSQL, and tests without vendor-specific SQL CTEs, while assuming single-repository graphs fit in memory.
3. **File-Level Git Diff Mapping**: Mapping `git diff` paths (`MODIFIED`, `DELETED`, `RENAMED`) to all entities in a file is deterministic and resilient to line shifts, though editing one helper inside a multi-function module attributes downstream dependents across all functions in that file until line/hunk AST range mapping is implemented.
4. **Structural Containment Excluded from Impact**: Separating `CONTAINS` from `DEPENDENCY_RELATIONSHIP_TYPES` eliminates noise where files and classes falsely appeared as dependents of every method inside them, while keeping class/file structure browseable in the Dependency Graph.
