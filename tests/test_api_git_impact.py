import subprocess
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.main import app
from app.db.database import Base
from app.db.migrations import init_db
from app.db.models import AnalysisRecord
from app.api.deps import get_db

test_engine = create_engine(
    "sqlite:///:memory:",
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
init_db(bind=test_engine)

def override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()

app.dependency_overrides[get_db] = override_get_db

client = TestClient(app)


def _init_git_repo(repo_dir):
    subprocess.run(["git", "init"], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.name", "Test"], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=repo_dir, check=True, capture_output=True)


def test_analyze_rejects_dirty_git_working_tree(tmp_path):
    repo_dir = tmp_path / "dirty_repo"
    repo_dir.mkdir()
    _init_git_repo(repo_dir)

    source = repo_dir / "file1.py"
    source.write_text("def my_func(): pass\n")
    subprocess.run(["git", "add", "."], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "Initial commit"], cwd=repo_dir, check=True, capture_output=True)

    source.write_text("def my_func(): return 42\n")

    response = client.post("/analyze", json={"repository_path": str(repo_dir)})

    assert response.status_code == 400
    assert response.json()["detail"] == (
        "Repository has uncommitted changes. Commit or stash them before analysis."
    )


def test_git_impact_api(tmp_path):
    repo_dir = tmp_path / "repo"
    repo_dir.mkdir()
    _init_git_repo(repo_dir)

    file1 = repo_dir / "file1.py"
    file1.write_text("def my_func(): pass\n")

    file2 = repo_dir / "file2.py"
    file2.write_text("from file1 import my_func\nmy_func()\n")

    subprocess.run(["git", "add", "."], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "Initial commit"], cwd=repo_dir, check=True, capture_output=True)

    # Run analysis
    res = client.post("/analyze", json={"repository_path": str(repo_dir)})
    assert res.status_code == 200
    analysis_id = res.json()["analysis_id"]

    # Modify file1.py
    file1.write_text("def my_func():\n    return True\n")

    # Request git-impact (working tree default)
    res = client.post(f"/analysis/{analysis_id}/git-impact", json={})
    assert res.status_code == 200

    data = res.json()
    assert len(data["changes"]) == 1
    assert data["changes"][0]["path"] == "file1.py"
    assert data["changes"][0]["change_type"] == "modified"

    mapped = {e["file_path"] for e in data["mapped_entities"]}
    assert "file1.py" in mapped

    affected = {e["file_path"] for e in data["potentially_affected_dependents"]}
    assert "file2.py" in affected


def test_git_impact_saved_analysis_commit_label(tmp_path):
    repo_dir = tmp_path / "repo_label"
    repo_dir.mkdir()
    _init_git_repo(repo_dir)

    file1 = repo_dir / "file1.py"
    file1.write_text("def my_func(): pass\n")
    subprocess.run(["git", "add", "."], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "Initial commit"], cwd=repo_dir, check=True, capture_output=True)

    res = client.post("/analyze", json={"repository_path": str(repo_dir)})
    assert res.status_code == 200
    analysis_id = res.json()["analysis_id"]

    file1.write_text("def my_func(): return 42\n")

    # The UI label "Saved analysis commit" should resolve to the saved commit_hash
    res = client.post(f"/analysis/{analysis_id}/git-impact", json={"base_ref": "Saved analysis commit"})
    assert res.status_code == 200
    data = res.json()
    assert len(data["changes"]) == 1
    assert data["changes"][0]["path"] == "file1.py"


def test_git_impact_explicit_git_references(tmp_path):
    repo_dir = tmp_path / "repo_explicit"
    repo_dir.mkdir()
    _init_git_repo(repo_dir)

    file1 = repo_dir / "file1.py"
    file1.write_text("def my_func(): pass\n")
    subprocess.run(["git", "add", "."], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "Initial commit"], cwd=repo_dir, check=True, capture_output=True)

    res = client.post("/analyze", json={"repository_path": str(repo_dir)})
    assert res.status_code == 200
    analysis_id = res.json()["analysis_id"]

    file1.write_text("def my_func(): return 'changed'\n")

    # 1. Valid explicit base_ref "HEAD"
    res = client.post(f"/analysis/{analysis_id}/git-impact", json={"base_ref": "HEAD"})
    assert res.status_code == 200
    assert len(res.json()["changes"]) == 1

    # 2. Non-existent explicit base_ref
    res = client.post(f"/analysis/{analysis_id}/git-impact", json={"base_ref": "non_existent_branch_xyz"})
    assert res.status_code == 400
    assert "Git reference 'non_existent_branch_xyz' does not exist in repository" in res.json()["detail"]

    # 3. Non-existent explicit target_ref
    res = client.post(f"/analysis/{analysis_id}/git-impact", json={"base_ref": "HEAD", "target_ref": "invalid_target_ref"})
    assert res.status_code == 400
    assert "Git target reference 'invalid_target_ref' does not exist in repository" in res.json()["detail"]


def test_git_impact_missing_saved_commit_hash(tmp_path):
    repo_dir = tmp_path / "repo_no_commit"
    repo_dir.mkdir()
    _init_git_repo(repo_dir)

    file1 = repo_dir / "file1.py"
    file1.write_text("def my_func(): pass\n")
    subprocess.run(["git", "add", "."], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "Initial commit"], cwd=repo_dir, check=True, capture_output=True)

    res = client.post("/analyze", json={"repository_path": str(repo_dir)})
    assert res.status_code == 200
    analysis_id = res.json()["analysis_id"]

    # Clear commit_hash to simulate legacy or unversioned analysis
    db = TestingSessionLocal()
    record = db.query(AnalysisRecord).filter(AnalysisRecord.id == analysis_id).first()
    record.commit_hash = None
    db.commit()
    db.close()

    # Omitted base_ref should return clear actionable 400
    res = client.post(f"/analysis/{analysis_id}/git-impact", json={})
    assert res.status_code == 400
    assert "Analysis has no saved commit hash. Please specify a valid base Git reference." in res.json()["detail"]

    # "Saved analysis commit" label should also return the actionable 400
    res = client.post(f"/analysis/{analysis_id}/git-impact", json={"base_ref": "Saved analysis commit"})
    assert res.status_code == 400
    assert "Analysis has no saved commit hash. Please specify a valid base Git reference." in res.json()["detail"]

    # User providing an explicit valid reference succeeds
    res = client.post(f"/analysis/{analysis_id}/git-impact", json={"base_ref": "HEAD"})
    assert res.status_code == 200


def test_git_impact_non_git_repository(tmp_path):
    non_git_dir = tmp_path / "non_git"
    non_git_dir.mkdir()
    file1 = non_git_dir / "file1.py"
    file1.write_text("def foo(): pass\n")

    res = client.post("/analyze", json={"repository_path": str(non_git_dir)})
    assert res.status_code == 200
    assert res.json()["commit_hash"] is None
    analysis_id = res.json()["analysis_id"]

    res = client.post(f"/analysis/{analysis_id}/git-impact", json={})
    assert res.status_code == 400
    assert "Repository path is not a Git repository" in res.json()["detail"]


def test_analyze_clean_git_repository_root_saves_commit_hash(tmp_path):
    repo_dir = tmp_path / "clean_repo"
    repo_dir.mkdir()
    _init_git_repo(repo_dir)

    file1 = repo_dir / "file1.py"
    file1.write_text("def hello(): return 'world'\n")
    subprocess.run(["git", "add", "."], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "Initial commit"], cwd=repo_dir, check=True, capture_output=True)

    head_commit = subprocess.run(
        ["git", "rev-parse", "HEAD"],
        cwd=repo_dir,
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()

    res = client.post("/analyze", json={"repository_path": str(repo_dir)})
    assert res.status_code == 200
    assert res.json()["commit_hash"] == head_commit


def test_analyze_and_git_impact_for_subdirectory_inside_git_repo(tmp_path):
    repo_dir = tmp_path / "parent_repo"
    subdir = repo_dir / "subproject"
    subdir.mkdir(parents=True)
    _init_git_repo(repo_dir)

    root_file = repo_dir / "root_mod.py"
    root_file.write_text("def root_fn(): pass\n")
    sub_file = subdir / "sub_mod.py"
    sub_file.write_text("def sub_fn(): return 1\n")

    subprocess.run(["git", "add", "."], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "Initial commit"], cwd=repo_dir, check=True, capture_output=True)

    # Clean parent repository: subdirectory should still NOT inherit parent's commit baseline
    clean_res = client.post("/analyze", json={"repository_path": str(subdir)})
    assert clean_res.status_code == 200
    clean_data = clean_res.json()
    assert clean_data["commit_hash"] is None
    assert clean_data["total_entities"] >= 1

    # Make parent repository dirty: subdirectory analysis should still succeed
    root_file.write_text("def root_fn(): return 'dirty'\n")
    dirty_res = client.post("/analyze", json={"repository_path": str(subdir)})
    assert dirty_res.status_code == 200
    dirty_data = dirty_res.json()
    assert dirty_data["commit_hash"] is None

    # Git impact for subdirectory analysis must fail clearly instead of using parent repo
    impact_default = client.post(f"/analysis/{dirty_data['analysis_id']}/git-impact", json={})
    assert impact_default.status_code == 400
    assert "not a Git repository root" in impact_default.json()["detail"]

    impact_head = client.post(f"/analysis/{dirty_data['analysis_id']}/git-impact", json={"base_ref": "HEAD"})
    assert impact_head.status_code == 400
    assert "not a Git repository root" in impact_head.json()["detail"]


def test_analyze_surfaces_git_execution_error(tmp_path, monkeypatch):
    from app.git.provider import GitError, GitProvider

    repo_dir = tmp_path / "broken_git"
    repo_dir.mkdir()

    def raise_git_error(_path: str) -> bool:
        raise GitError("Failed to inspect Git repository: fatal: detected dubious ownership")

    monkeypatch.setattr(GitProvider, "is_git_repository_root", staticmethod(raise_git_error))

    res = client.post("/analyze", json={"repository_path": str(repo_dir)})
    assert res.status_code == 400
    assert "dubious ownership" in res.json()["detail"]


def _commit_files(repo_dir, files: dict[str, str]):
    repo_dir.mkdir(parents=True, exist_ok=True)
    _init_git_repo(repo_dir)
    for rel_path, content in files.items():
        target = repo_dir / rel_path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "Initial commit"], cwd=repo_dir, check=True, capture_output=True)


def test_analyze_rejects_staged_python_file(tmp_path):
    repo_dir = tmp_path / "staged_py"
    _commit_files(repo_dir, {"mod.py": "def base(): pass\n"})

    extra = repo_dir / "staged_new.py"
    extra.write_text("def added(): pass\n", encoding="utf-8")
    subprocess.run(["git", "add", "staged_new.py"], cwd=repo_dir, check=True, capture_output=True)

    res = client.post("/analyze", json={"repository_path": str(repo_dir)})
    assert res.status_code == 400
    assert res.json()["detail"] == (
        "Repository has uncommitted changes. Commit or stash them before analysis."
    )


def test_analyze_rejects_untracked_python_file(tmp_path):
    repo_dir = tmp_path / "untracked_py"
    _commit_files(repo_dir, {"mod.py": "def base(): pass\n"})

    nested = repo_dir / "pkg" / "new_mod.py"
    nested.parent.mkdir(parents=True)
    nested.write_text("def untracked(): pass\n", encoding="utf-8")

    res = client.post("/analyze", json={"repository_path": str(repo_dir)})
    assert res.status_code == 400
    assert res.json()["detail"] == (
        "Repository has uncommitted changes. Commit or stash them before analysis."
    )


def test_analyze_rejects_deleted_python_file(tmp_path):
    repo_dir = tmp_path / "deleted_py"
    _commit_files(repo_dir, {"mod.py": "def base(): pass\n", "other.py": "def keep(): pass\n"})

    (repo_dir / "other.py").unlink()

    res = client.post("/analyze", json={"repository_path": str(repo_dir)})
    assert res.status_code == 400
    assert res.json()["detail"] == (
        "Repository has uncommitted changes. Commit or stash them before analysis."
    )


def test_analyze_rejects_renamed_python_file(tmp_path):
    repo_dir = tmp_path / "renamed_py"
    _commit_files(repo_dir, {"old_mod.py": "def base(): pass\n"})

    subprocess.run(["git", "mv", "old_mod.py", "new_mod.txt"], cwd=repo_dir, check=True, capture_output=True)

    res = client.post("/analyze", json={"repository_path": str(repo_dir)})
    assert res.status_code == 400
    assert res.json()["detail"] == (
        "Repository has uncommitted changes. Commit or stash them before analysis."
    )


def test_analyze_allows_non_python_changes(tmp_path):
    repo_dir = tmp_path / "dirty_non_py"
    _commit_files(
        repo_dir,
        {
            "mod.py": "def base(): return 1\n",
            "README.md": "# Initial\n",
        },
    )
    head_commit = subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=repo_dir, check=True, capture_output=True, text=True
    ).stdout.strip()

    (repo_dir / "README.md").write_text("# Updated\n", encoding="utf-8")
    (repo_dir / "notes.txt").write_text("scratch note\n", encoding="utf-8")
    (repo_dir / "local.db").write_text("sqlite placeholder\n", encoding="utf-8")
    subprocess.run(["git", "add", "notes.txt"], cwd=repo_dir, check=True, capture_output=True)

    res = client.post("/analyze", json={"repository_path": str(repo_dir)})
    assert res.status_code == 200
    assert res.json()["commit_hash"] == head_commit


def test_analyze_allows_renamed_non_python_file(tmp_path):
    repo_dir = tmp_path / "renamed_non_py"
    _commit_files(
        repo_dir,
        {
            "mod.py": "def base(): return 1\n",
            "README.md": "# Initial\n",
        },
    )
    head_commit = subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=repo_dir, check=True, capture_output=True, text=True
    ).stdout.strip()

    subprocess.run(["git", "mv", "README.md", "GUIDE.md"], cwd=repo_dir, check=True, capture_output=True)

    res = client.post("/analyze", json={"repository_path": str(repo_dir)})
    assert res.status_code == 200
    assert res.json()["commit_hash"] == head_commit


def test_analyze_missing_git_executable_returns_error(tmp_path, monkeypatch):
    import subprocess as sp

    repo_dir = tmp_path / "missing_git_exe"
    repo_dir.mkdir()

    def raise_missing(*_args, **_kwargs):
        raise FileNotFoundError("git not found")

    monkeypatch.setattr(sp, "run", raise_missing)

    res = client.post("/analyze", json={"repository_path": str(repo_dir)})
    assert res.status_code == 400
    assert res.json()["detail"] == "Git executable not found"
