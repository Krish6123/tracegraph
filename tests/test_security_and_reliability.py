import os
import subprocess
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.analysis.engine import analyze_repository
from app.api.deps import get_db
from app.main import app
from app.scanner.repository import find_python_files

test_engine = create_engine(
    "sqlite:///:memory:",
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)


def override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture()
def api_client():
    from app.db.migrations import init_db

    init_db(bind=test_engine)
    prev = app.dependency_overrides.get(get_db)
    app.dependency_overrides[get_db] = override_get_db
    try:
        yield TestClient(app)
    finally:
        if prev is None:
            app.dependency_overrides.pop(get_db, None)
        else:
            app.dependency_overrides[get_db] = prev


def test_allowed_root_permits_valid_and_nested_repositories(tmp_path, monkeypatch, api_client):
    workspace = tmp_path / "workspace"
    nested_repo = workspace / "org" / "my_service"
    nested_repo.mkdir(parents=True)
    (nested_repo / "app.py").write_text("def run():\n    return 1\n", encoding="utf-8")

    monkeypatch.setenv("TRACEGRAPH_ALLOWED_ROOT", str(workspace))

    res = api_client.post("/analyze", json={"repository_path": str(nested_repo)})
    assert res.status_code == 200
    body = res.json()
    assert body["total_entities"] == 2

    summary = api_client.get(f"/analysis/{body['analysis_id']}")
    assert summary.status_code == 200
    assert summary.json()["total_entities"] == 2
    assert summary.json()["total_relationships"] == 1


def test_allowed_root_rejects_outside_and_nonexistent_paths(tmp_path, monkeypatch, api_client):
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    outside = tmp_path / "outside_secret"
    outside.mkdir()
    (outside / "secret.py").write_text("def hidden():\n    pass\n", encoding="utf-8")

    monkeypatch.setenv("TRACEGRAPH_ALLOWED_ROOT", str(workspace))

    # Existing directory outside allowed root -> 400
    res_out = api_client.post("/analyze", json={"repository_path": str(outside)})
    assert res_out.status_code == 400
    assert "outside the allowed" in res_out.json()["detail"].lower()

    # Traversal attempt using .. -> 400
    res_trav = api_client.post("/analyze", json={"repository_path": str(workspace / ".." / "outside_secret")})
    assert res_trav.status_code == 400
    assert "outside the allowed" in res_trav.json()["detail"].lower()

    # Nonexistent path inside allowed root -> 400
    res_missing = api_client.post("/analyze", json={"repository_path": str(workspace / "missing_repo")})
    assert res_missing.status_code == 400
    assert "does not exist" in res_missing.json()["detail"].lower()


def test_allowed_root_blocks_symlink_escape(tmp_path, monkeypatch, api_client):
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "leak.py").write_text("def secret():\n    pass\n", encoding="utf-8")

    symlink_repo = workspace / "escaped_repo"
    try:
        os.symlink(outside, symlink_repo, target_is_directory=True)
    except OSError:
        pytest.skip("Creating directory symlinks requires elevated privileges on this host")

    monkeypatch.setenv("TRACEGRAPH_ALLOWED_ROOT", str(workspace))

    res = api_client.post("/analyze", json={"repository_path": str(symlink_repo)})
    assert res.status_code == 400
    assert "outside the allowed" in res.json()["detail"].lower()


def test_scanner_skips_symlinks_pointing_outside_repository(tmp_path):
    repo = tmp_path / "repo"
    repo.mkdir()
    (repo / "valid.py").write_text("def ok():\n    pass\n", encoding="utf-8")

    outside = tmp_path / "outside.py"
    outside.write_text("def escape():\n    pass\n", encoding="utf-8")

    link_path = repo / "escaped.py"
    try:
        os.symlink(outside, link_path)
    except OSError:
        pytest.skip("Creating file symlinks requires elevated privileges on this host")

    found = find_python_files(str(repo))
    assert [p.name for p in found] == ["valid.py"]


def test_analyze_records_syntax_and_unicode_errors_without_crashing(tmp_path, api_client):
    repo = tmp_path / "mixed_errors"
    repo.mkdir()
    (repo / "good.py").write_text("def ok():\n    return 1\n", encoding="utf-8")
    (repo / "bad_syntax.py").write_text("def broken(:\n", encoding="utf-8")
    (repo / "bad_encoding.py").write_bytes(b"\xff\xfe\x00\x80invalid_utf8")

    result = analyze_repository(str(repo))
    assert any(path == "bad_syntax.py" for path, _ in result.parse_errors)
    assert any(path == "bad_encoding.py" and "UnicodeDecodeError" in msg for path, msg in result.parse_errors)
    assert any(e.name == "ok" for e in result.entities)

    res = api_client.post("/analyze", json={"repository_path": str(repo)})
    assert res.status_code == 200
    aid = res.json()["analysis_id"]
    summary = api_client.get(f"/analysis/{aid}").json()
    assert len(summary["parse_errors"]) == 2


def test_analyze_unexpected_500_hides_internal_exception_details(tmp_path, api_client):
    repo = tmp_path / "ok_repo"
    repo.mkdir()
    (repo / "a.py").write_text("x = 1\n", encoding="utf-8")

    with patch("app.api.router.analyze_repository", side_effect=RuntimeError("/secret/internal/db/password")):
        res = api_client.post("/analyze", json={"repository_path": str(repo)})

    assert res.status_code == 500
    assert "/secret/internal" not in res.json()["detail"]
    assert res.json()["detail"] == "Repository analysis failed due to an internal error."


def test_git_impact_rejects_flag_like_refs_via_api(tmp_path, api_client):
    repo = tmp_path / "git_repo"
    repo.mkdir()
    subprocess.run(["git", "init"], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.name", "T"], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "t@e.com"], cwd=repo, check=True, capture_output=True)
    (repo / "m.py").write_text("def f():\n    return 1\n", encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=repo, check=True, capture_output=True)

    aid = api_client.post("/analyze", json={"repository_path": str(repo)}).json()["analysis_id"]

    res = api_client.post(f"/analysis/{aid}/git-impact", json={"base_ref": "--output=pwned"})
    assert res.status_code == 400
    assert "Invalid Git reference" in res.json()["detail"]

    res2 = api_client.post(f"/analysis/{aid}/git-impact", json={"base_ref": "HEAD", "target_ref": "HEAD\x00bad"})
    assert res2.status_code == 400
    assert "Invalid Git reference" in res2.json()["detail"]
