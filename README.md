# Tracegraph

**Deterministic static code-impact and dependency exploration for Python repositories.**

Tracegraph parses Python source trees using the standard-library Abstract Syntax Tree (`ast`) — without executing target code — builds a bidirectional entity-relationship graph (`FILE`, `CLASS`, `FUNCTION`), traces transitive dependency blast radius, and maps Git file changes back to potentially affected callers and importers.

---

## Problem Statement

*Before modifying a shared function, class, or module, what else in the codebase might be affected?*

In nontrivial Python repositories, simple text search misses multi-hop call chains and conflates enclosing files or classes with true runtime dependents, while running untrusted target code or installing project dependencies just to inspect imports is slow and risky.

Tracegraph solves this with a repeatable static pipeline:
1. **Parse without executing** — inspect `.py` source files purely via Python's `ast` module.
2. **Separate containment from dependency propagation** — retain `CONTAINS` edges for structural inspection while traversing only `IMPORTS`, `CALLS`, and `INSTANTIATES` during impact analysis.
3. **Connect static structure to Git baselines** — record clean repository-root commits and map subsequent working-tree or ref diffs back to potentially affected downstream entities.

---

## Key Features

- **Five-Screen Workspace (`Repository`, `Overview`, `Dependency Graph`, `Impact Analysis`, `Git Changes`)**: Built in React 18, TypeScript, and Vite with persisted session restoration.
- **Interactive Cytoscape Dependency Graph**: Lazy-loaded Cytoscape.js workspace supporting **ELK Layered** (Left-Right / Top-Down) and **fCoSE** force layouts, 1-hop / 2-hop neighbourhood switching, full-repository entity browsing/filtering (`FILE`, `CLASS`, `FUNCTION`), progressive expansion, ownership-aware branch collapse, node pinning, directed Path-to-Target highlighting, relationship filters, minimap, and Full Canvas mode.
- **Cycle-Safe Transitive Impact Analysis**: Distinguishes direct (1-hop) and indirect (2+ hop) dependencies and dependents across `IMPORTS`, `CALLS`, and `INSTANTIATES`, excluding structural parents (`CONTAINS`).
- **Relative Imports & `src/`-Layout Resolution**: Resolves single-dot and multi-dot relative imports (`from .database import connect`, `from ..utils import validate`, `from . import mod`, `__init__.py` re-exports) and automatically detects conventional `src/` package roots without mistaking `src` for a Python package.
- **Git Baseline & Ref-Diff Impact**: Captures the repository root `HEAD` baseline when no uncommitted `.py` changes exist, rejects dirty Python working trees while allowing untracked/modified non-Python files (such as docs or notes), and maps modified, deleted, renamed (`old_path`), and added Python files across working-tree changes or explicit Git references.
- **Hardened Execution & Boundaries**: Supports `TRACEGRAPH_ALLOWED_ROOT` path & symlink-escape enforcement, validates Git refs against option/flag injection (`--end-of-options`), enforces 30-second Git timeouts, serves generic HTTP 500 errors, and runs Docker containers as non-root `tracegraph` bound to `127.0.0.1`.

---

## Screenshots

Captured at `1440×900` against `psf/requests` (`overview.png`, `dependency-graph.png`, `impact-analysis.png`) and a disposable Python Git fixture (`git-changes.png`):

### Repository Overview (`psf/requests`)
Entity/relationship totals, detected Python packages, baseline commit badge (`76dfda3`), and parse diagnostics.

![Tracegraph Overview](docs/screenshots/overview.png)

### Dependency Graph (`HTTPAdapter.send` — ELK Layered Left-Right)
Interactive Cytoscape canvas with 1-hop neighbourhood, relationship legend/filters, minimap, and entity inspector.

![Tracegraph Dependency Graph](docs/screenshots/dependency-graph.png)

### Impact Analysis (`Session.send`)
Direct (`1 hop`) vs indirect (`2+ hops`) downstream dependents with reconstructed cycle-safe dependency paths (excluding `CONTAINS`).

![Tracegraph Impact Analysis](docs/screenshots/impact-analysis.png)

### Git Changes (`billing-service` fixture)
Maps modified Python files (`billing/models.py`) to baseline entities and downstream dependents while cleanly separating unmapped files (`README.md`).

![Tracegraph Git Changes](docs/screenshots/git-changes.png)

---

## Architecture Overview

Tracegraph cleanly separates ingestion, static analysis, graph traversal, persistence, and visualization. For detailed module breakdowns, schemas, and design trade-offs, see [docs/architecture.md](docs/architecture.md).

```mermaid
flowchart LR
    Repo["Python Repository\n(.py files + optional .git)"] --> Scanner["Repository Scanner\napp/scanner/repository.py"]
    Scanner --> Parser["AST Parser & Import Resolver\napp/parser/"]
    Parser --> Graph["DependencyGraph\napp/graph/dependency_graph.py"]
    Parser --> DB[("SQLAlchemy Storage\nSQLite / PostgreSQL")]
    DB -. Hydrate .-> Graph
    Graph --> Impact["Impact Engine\napp/analysis/impact.py"]
    Git["GitProvider CLI\napp/git/provider.py"] --> GitImpact["Git Impact Engine\napp/analysis/git_impact.py"]
    Graph --> GitImpact
    Impact --> API["FastAPI REST API\napp/api/router.py"]
    GitImpact --> API
    API --> UI["React + Cytoscape UI\nfrontend/"]
    Impact --> CLI["Terminal CLI\napp/cli.py"]
```

---

## Technology Stack

| Layer | Technologies |
|---|---|
| **Backend API & Analysis** | Python 3.11+, standard-library `ast`, FastAPI, Pydantic v2, Uvicorn |
| **Persistence** | SQLAlchemy 2.0, SQLite (`sqlite:///./nexus.db` default), PostgreSQL (`psycopg` v3), incremental schema migrations |
| **Version Control Integration** | System `git` CLI invoked via `subprocess.run(..., shell=False)` with NUL-delimited (`-z`) output |
| **Frontend Workspace** | React 18, TypeScript 5, Vite 6, CSS design tokens, lazy-loaded Cytoscape.js, `cytoscape-elk` / `elkjs`, `cytoscape-fcose` |
| **Testing & CI** | `pytest`, Node built-in test runner (`node --test` + `esbuild`), Playwright (Chromium E2E), GitHub Actions |
| **Deployment** | Multi-stage Docker builds (`python:3.11-slim` backend + `node:20-alpine` / `nginx:1.27-alpine` frontend) via Docker Compose |

---

## How It Works

1. **Repository Scanning (`app/scanner/repository.py`)**:
   - Validates paths with `Path.resolve()`, rejects paths or symlink targets escaping `TRACEGRAPH_ALLOWED_ROOT` (when configured), recursively finds sorted `.py` files, skips symlinks escaping the repository root, and detects conventional `src/` layout roots (when `src/__init__.py` is absent).
2. **Python AST Parsing (`app/parser/`)**:
   - Parses each file with `ast.parse()` without importing or executing repository code. Per-file `SyntaxError`, `UnicodeDecodeError`, and `OSError` issues are logged and captured in `parse_errors` so remaining files still analyze cleanly.
3. **Entity Extraction**:
   - Extracts deterministic entities (`FILE`, `CLASS`, `FUNCTION` including methods) keyed by repository-relative POSIX path, entity name, and starting line number (for example `function:services/payment.py:process_payment:42`).
4. **Dependency Graph Construction (`app/graph/dependency_graph.py`)**:
   - Populates forward and reverse adjacency lists across four relationship types: `CONTAINS`, `IMPORTS`, `CALLS`, and `INSTANTIATES`. Ambiguous dynamic calls or external third-party imports are intentionally omitted rather than guessed.
5. **Impact Analysis (`app/analysis/impact.py`)**:
   - Walks forward dependencies (`direct_dependencies`, `indirect_dependencies`) and reverse dependents (`direct_dependents`, `indirect_dependents`) with cycle-safe BFS/DFS using only `DEPENDENCY_RELATIONSHIP_TYPES` (`IMPORTS`, `CALLS`, `INSTANTIATES`), leaving structural `CONTAINS` relationships out of blast-radius propagation.
6. **Git-Aware Change Analysis (`app/git/provider.py`, `app/analysis/git_impact.py`)**:
   - Uses `git rev-parse --show-prefix` to distinguish actual repository roots from nested subdirectories, inspects Python working-tree changes via `git status --porcelain=v1 -z --untracked-files=all`, validates arbitrary refs with `GitProvider.validate_ref` + `--end-of-options`, parses `git diff --name-status -z`, and maps `MODIFIED`, `DELETED`, and `RENAMED` (`old_path`) files at file granularity to baseline entities and downstream dependents.

---

## Installation

Clone the repository and choose either **Docker Compose** (recommended for isolated one-command startup) or **Local Development**:

```bash
git clone https://github.com/Krish6123/tracegraph.git
cd tracegraph
```

Prerequisites depend on your chosen workflow:
- **Docker Compose**: Docker and Docker Compose v2.
- **Local Development**: Python 3.11+ (3.10+ compatible locally), Node.js 20+ (`npm`), and `git` available on `PATH`.

---

## Docker Setup

Run the FastAPI backend and Nginx-served React frontend together with one command:

```bash
docker compose up --build
# Or detached:
docker compose up -d --build
```

Once running:
- **Frontend UI (Nginx + `/api` reverse proxy):** `http://localhost:3000` (bound to `127.0.0.1:3000`)
- **Backend API (Direct):** `http://localhost:8000` (bound to `127.0.0.1:8000`; `/health`, `/docs`)

### Analyzing Repositories in Docker

Docker Compose mounts only `./repositories` into the backend container at `/workspace` (read-only) with `TRACEGRAPH_ALLOWED_ROOT=/workspace` and runs the backend process as non-root user `tracegraph` (`uid=999`):

1. Place or clone a Python project into `./repositories/`:
   ```bash
   git clone https://github.com/psf/requests.git repositories/requests
   ```
2. Analyze the **container path** in the UI or via API:
   ```text
   /workspace/requests
   ```

### Persistence, Configuration & Troubleshooting

- **Database Persistence**: Named volume `tracegraph_data` mounts at `/app/data` (`DATABASE_URL=sqlite:////app/data/nexus.db`), preserving saved analyses across `docker compose down` and rebuilds. Run `docker compose down -v` only if you want to remove persisted data.
- **Environment Overrides**: Copy [.env.example](.env.example) to `.env` to customize `FRONTEND_PORT`, `BACKEND_PORT`, `DATABASE_URL`, or `TRACEGRAPH_ALLOWED_ROOT`.
- **Upgrading Existing SQLite Volumes**: If upgrading from an older root-owned `tracegraph_data` volume, ensure `/app/data` is owned by `tracegraph` without deleting existing data:
  ```bash
  docker compose run --rm --no-deps -u root --entrypoint chown backend -R tracegraph:tracegraph /app/data
  ```
- **Git Ownership on Mounted Directories**: [Dockerfile](Dockerfile) configures `safe.directory` strictly for `'/workspace/*'` and `core.autocrlf true` inside the backend container image while keeping ownership protection active outside `/workspace`.

---

## Local Development Setup

### Backend (FastAPI + SQLite/PostgreSQL)

**Windows (PowerShell):**
```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python -m uvicorn app.main:app --reload
```

**Linux / macOS:**
```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python -m uvicorn app.main:app --reload
```

Optional environment variables:
- `TRACEGRAPH_ALLOWED_ROOT`: Restrict `POST /analyze` and Git Impact paths to a chosen workspace directory (recommended if exposing locally beyond tests). Unset by default for local developer convenience.
  ```powershell
  $env:TRACEGRAPH_ALLOWED_ROOT = "C:\Users\yourname\Projects"
  ```
  ```bash
  export TRACEGRAPH_ALLOWED_ROOT="/home/yourname/projects"
  ```
- `DATABASE_URL`: Defaults to local SQLite (`sqlite:///./nexus.db`); switch to PostgreSQL with `postgresql+psycopg://user:password@localhost:5432/tracegraph`.
- `TRACEGRAPH_LOG_LEVEL`: Logging verbosity (`INFO` default).

### Frontend (Vite Dev Server)

In a second terminal:
```bash
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173`. Vite proxies `/api/*` requests to `http://127.0.0.1:8000` (overrideable via `TRACEGRAPH_API_TARGET`).

### CLI & REST API

```bash
python -m app.cli examples/sample_project
```

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/health` | Health check (`{"status": "ok"}`) |
| `POST` | `/analyze` | Validate path, scan repository, persist entities/relationships, capture clean Git baseline |
| `GET` | `/analysis/{id}` | Retrieve analysis summary (`COUNT(*)` totals, packages, `parse_errors`, `commit_hash`) |
| `GET` | `/analysis/{id}/entities` | List all extracted entities |
| `GET` | `/analysis/{id}/relationships` | List all extracted relationships |
| `GET` | `/analysis/{id}/impact?entity_id=...` | Compute direct & indirect dependencies and dependents |
| `POST` | `/analysis/{id}/git-impact` | Diff working tree or validated Git refs against baseline |

---

## Running Automated Tests

### Backend (`pytest`)
```bash
python -m pytest -v
```
Runs 111 unit, integration, AST resolution, graph cycle, migration, Git diff, and security boundary tests.

### Frontend Unit Tests & Production Build
```bash
cd frontend
npm test
npm run build
```
Runs TypeScript-compiled unit tests (`node --test`) and `tsc -b && vite build` (output to `frontend/dist/`).

### End-to-End Browser Tests (Playwright Chromium)
Playwright launches an isolated FastAPI server (`127.0.0.1:8100` backed by a temporary SQLite DB) and Vite server (`127.0.0.1:4173`) against temporary Git fixtures:
```bash
cd frontend
npx playwright install chromium   # first-time setup
npm run test:e2e
npm run test:e2e:headed           # visible browser debugging
npx playwright show-report        # open HTML report
```

### Continuous Integration
On every push and pull request targeting `main`, [.github/workflows/ci.yml](.github/workflows/ci.yml) runs `backend` (Python 3.11 + `pytest`), `frontend` (Node 20 + `npm ci`, `npm test`, `npm run build`), and `e2e` (Chromium Playwright tests with Playwright HTML/failure artifact uploads).

---

## Real-World Repository Validation

Benchmarked inside the Docker backend against shallow clones of three `src/`-layout Python repositories (`psf/requests`, `pallets/flask`, and `pallets/click` — 211 Python files, 4,747 entities, and 6,455 relationships total, 0 parse errors):

- **Relative & `src/`-layout imports:** All 444 relative `ImportFrom` statements (`requests`: 89, `flask`: 176, `click`: 179) resolved accurately.
- **Manual precision sample:** 20 / 20 sampled `CALLS` edges verified accurate against source code (0 false positives in the sample).
- **Median Docker runtimes (3 runs):** `analyze_repository()` completed in `2.28s` (`requests`), `4.20s` (`flask`), and `4.73s` (`click`); full `POST /analyze` completed in `4.34s`, `6.03s`, and `5.26s`.

Full methodology, commit SHAs, and findings are documented in [docs/real_repository_validation.md](docs/real_repository_validation.md).

---

## Known Limitations

- **Static-only Python scope**: Does not execute target code; dynamic imports (`importlib`, `__import__`), `getattr`/`setattr`, callbacks, `*` imports from unresolved modules, and C extensions / `.pyi` type stubs are outside scope. Ambiguous calls on untyped receivers are omitted rather than guessed.
- **File-level Git impact granularity**: Git diffs map changed lines/hunks at file level (`MODIFIED`, `DELETED`, `RENAMED` via `old_path`), meaning all entities in a changed file contribute to potentially affected dependents.
- **Standard `src/` layout detection only**: Automatically detects conventional top-level `src/` roots (without `src/__init__.py`); custom multi-root or `lib/` `PYTHONPATH` setups are not inferred.
- **Single-user deployment scope**: No built-in user authentication, API rate limiting, repository size quotas, or Nginx `Content-Security-Policy` header; deploy behind a reverse proxy with authentication if exposing outside localhost.

---

## Future Improvements

- Line/hunk-level AST range mapping for Git diffs so untouched functions inside modified files do not widen blast radius unnecessarily.
- Configurable custom source roots beyond top-level `src/`.
- Inheritance (`MRO`) edge extraction (`INHERITS`) and richer class-attribute type inference across methods.
- Incremental re-analysis caching unchanged `.py` files between commits.
- Exportable architecture/impact reports (JSON / GraphML / Markdown summaries).
