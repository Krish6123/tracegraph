import pytest
from unittest.mock import patch, MagicMock
from app.git.provider import GitProvider, GitError
from app.git.models import ChangeType

def test_get_current_commit():
    with patch("subprocess.run") as mock_run:
        mock_result = MagicMock()
        mock_result.stdout = "1234567890abcdef\n"
        mock_run.return_value = mock_result
        
        commit = GitProvider.get_current_commit("/fake/repo")
        assert commit == "1234567890abcdef"
        mock_run.assert_called_once()

def test_get_current_commit_error():
    with patch("subprocess.run") as mock_run:
        import subprocess
        mock_run.side_effect = subprocess.CalledProcessError(1, "git", stderr="fatal: not a git repo")
        
        with pytest.raises(GitError):
            GitProvider.get_current_commit("/fake/repo")

def test_get_changed_files_diff():
    with patch("subprocess.run") as mock_run:
        mock_result = MagicMock()
        mock_result.stdout = "M\x00file1.py\x00A\x00file2.py\x00D\x00file3.py\x00R100\x00old.py\x00new.py\x00"
        mock_run.return_value = mock_result

        changes = GitProvider.get_changed_files("/fake/repo", "HEAD~1", "HEAD")

        assert len(changes) == 4
        assert changes[0].change_type == ChangeType.MODIFIED
        assert changes[0].path == "file1.py"

        assert changes[1].change_type == ChangeType.ADDED
        assert changes[1].path == "file2.py"

        assert changes[2].change_type == ChangeType.DELETED
        assert changes[2].path == "file3.py"

        assert changes[3].change_type == ChangeType.RENAMED
        assert changes[3].path == "new.py"
        assert changes[3].old_path == "old.py"


def test_get_changed_files_working_tree():
    with patch("subprocess.run") as mock_run:
        mock_diff = MagicMock()
        mock_diff.stdout = "M\x00file 1.py\x00"

        mock_untracked = MagicMock()
        mock_untracked.stdout = "dir with spaces/untracked file.py\x00"

        mock_run.side_effect = [mock_diff, mock_untracked]

        changes = GitProvider.get_changed_files("/fake/repo", "HEAD")

        assert len(changes) == 2
        assert changes[0].change_type == ChangeType.MODIFIED
        assert changes[0].path == "file 1.py"
        assert changes[1].change_type == ChangeType.ADDED
        assert changes[1].path == "dir with spaces/untracked file.py"


def test_is_git_repository_root_at_root():
    with patch("subprocess.run") as mock_run:
        mock_run.return_value = MagicMock(returncode=0, stdout="true\n\n", stderr="")
        assert GitProvider.is_git_repository_root("/fake/repo") is True


def test_is_git_repository_root_in_subdirectory():
    with patch("subprocess.run") as mock_run:
        mock_run.return_value = MagicMock(returncode=0, stdout="true\nexamples/sample_project/\n", stderr="")
        assert GitProvider.is_git_repository_root("/fake/repo/examples/sample_project") is False


def test_is_git_repository_root_outside_git_repo():
    with patch("subprocess.run") as mock_run:
        mock_run.return_value = MagicMock(
            returncode=128,
            stdout="",
            stderr="fatal: not a git repository (or any of the parent directories): .git\n",
        )
        assert GitProvider.is_git_repository_root("/fake/non_git") is False


def test_is_git_repository_root_raises_on_git_execution_error():
    with patch("subprocess.run") as mock_run:
        mock_run.return_value = MagicMock(
            returncode=128,
            stdout="",
            stderr="fatal: detected dubious ownership in repository at '/fake/repo'\n",
        )
        with pytest.raises(GitError, match="dubious ownership"):
            GitProvider.is_git_repository_root("/fake/repo")


def test_is_git_repository_root_raises_when_git_missing():
    with patch("subprocess.run", side_effect=FileNotFoundError):
        with pytest.raises(GitError, match="Git executable not found"):
            GitProvider.is_git_repository_root("/fake/repo")


def test_is_git_repository_root_inside_git_metadata_dir():
    with patch("subprocess.run") as mock_run:
        mock_run.return_value = MagicMock(returncode=0, stdout="false\n\n", stderr="")
        assert GitProvider.is_git_repository_root("/fake/repo/.git") is False


@pytest.mark.parametrize("stdout", ["", None])
def test_is_git_repository_root_raises_on_empty_output(stdout):
    with patch("subprocess.run") as mock_run:
        mock_run.return_value = MagicMock(returncode=0, stdout=stdout, stderr="")
        with pytest.raises(GitError, match="Unexpected empty output"):
            GitProvider.is_git_repository_root("/fake/repo")


@pytest.mark.parametrize(
    "stdout",
    [
        "true\n",
        "false\n",
        "true\n\nextra\n",
        "maybe\n\n",
    ],
)
def test_is_git_repository_root_raises_on_malformed_or_incomplete_output(stdout):
    with patch("subprocess.run") as mock_run:
        mock_run.return_value = MagicMock(returncode=0, stdout=stdout, stderr="")
        with pytest.raises(GitError, match="Unexpected output from git rev-parse"):
            GitProvider.is_git_repository_root("/fake/repo")


def test_is_git_repository_root_raises_on_os_error():
    with patch("subprocess.run", side_effect=PermissionError("access denied")):
        with pytest.raises(GitError, match="Failed to execute Git"):
            GitProvider.is_git_repository_root("/fake/repo")


def _init_temp_git_repo(repo_dir, files: dict[str, str]):
    import subprocess

    repo_dir.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "init"], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.name", "Test"], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=repo_dir, check=True, capture_output=True)
    for rel_path, content in files.items():
        target = repo_dir / rel_path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "Initial commit"], cwd=repo_dir, check=True, capture_output=True)


def test_has_uncommitted_changes_clean_repo(tmp_path):
    repo_dir = tmp_path / "clean"
    _init_temp_git_repo(repo_dir, {"app.py": "def run(): pass\n", "README.md": "hi\n"})
    assert GitProvider.has_uncommitted_changes(str(repo_dir)) is False


def test_has_uncommitted_changes_ignores_non_python_files(tmp_path):
    import subprocess

    repo_dir = tmp_path / "non_py_changes"
    _init_temp_git_repo(
        repo_dir,
        {
            "app.py": "def run(): pass\n",
            "README.md": "v1\n",
            "old.txt": "delete me\n",
            "rename_me.md": "move me\n",
        },
    )

    (repo_dir / "README.md").write_text("v2\n", encoding="utf-8")
    (repo_dir / "old.txt").unlink()
    (repo_dir / "untracked.db").write_text("db\n", encoding="utf-8")
    (repo_dir / "staged.txt").write_text("staged\n", encoding="utf-8")
    subprocess.run(["git", "add", "staged.txt"], cwd=repo_dir, check=True, capture_output=True)
    subprocess.run(["git", "mv", "rename_me.md", "renamed.md"], cwd=repo_dir, check=True, capture_output=True)

    assert GitProvider.has_uncommitted_changes(str(repo_dir)) is False


def test_has_uncommitted_changes_detects_python_file_with_spaces_and_renames(tmp_path):
    import subprocess

    repo_dir = tmp_path / "py_rename"
    _init_temp_git_repo(
        repo_dir,
        {
            "old name.txt": "x = 1\n",
            "mod.py": "def f(): pass\n",
        },
    )

    # Renaming a non-Python file into a Python file must be detected
    subprocess.run(["git", "mv", "old name.txt", "new name.py"], cwd=repo_dir, check=True, capture_output=True)
    assert GitProvider.has_uncommitted_changes(str(repo_dir)) is True


def test_has_uncommitted_changes_handles_copy_entries_in_porcelain_z():
    with patch("subprocess.run") as mock_run:
        mock_run.return_value = MagicMock(stdout="C  copied.py\x00source.txt\x00", stderr="")
        assert GitProvider.has_uncommitted_changes("/fake/repo") is True

    with patch("subprocess.run") as mock_run:
        mock_run.return_value = MagicMock(stdout="C  copied.txt\x00source.txt\x00", stderr="")
        assert GitProvider.has_uncommitted_changes("/fake/repo") is False


def test_has_uncommitted_changes_raises_when_git_missing():
    with patch("subprocess.run", side_effect=FileNotFoundError):
        with pytest.raises(GitError, match="Git executable not found"):
            GitProvider.has_uncommitted_changes("/fake/repo")


def test_has_uncommitted_changes_raises_on_called_process_error():
    import subprocess

    with patch(
        "subprocess.run",
        side_effect=subprocess.CalledProcessError(128, "git", stderr="fatal: dubious ownership"),
    ):
        with pytest.raises(GitError, match="Failed to inspect Git working tree: fatal: dubious ownership"):
            GitProvider.has_uncommitted_changes("/fake/repo")


@pytest.mark.parametrize(
    "stdout",
    [
        "bad\x00",
        "R  new.py\x00",
        "R  new.py\x00\x00",
    ],
)
def test_has_uncommitted_changes_raises_on_malformed_porcelain_z_output(stdout):
    with patch("subprocess.run") as mock_run:
        mock_run.return_value = MagicMock(stdout=stdout, stderr="")
        with pytest.raises(GitError):
            GitProvider.has_uncommitted_changes("/fake/repo")


@pytest.mark.parametrize("bad_ref", ["-rf", "--output=evil", "HEAD\x00", "main\n--flag", "   "])
def test_validate_git_ref_rejects_flags_and_control_chars(bad_ref):
    with pytest.raises(GitError):
        GitProvider.validate_ref(bad_ref)
    with pytest.raises(GitError):
        GitProvider.ref_exists("/fake/repo", bad_ref)
    with pytest.raises(GitError):
        GitProvider.get_changed_files("/fake/repo", bad_ref)


def test_git_timeout_raises_clean_git_error():
    import subprocess

    with patch("subprocess.run", side_effect=subprocess.TimeoutExpired(cmd="git", timeout=30)):
        with pytest.raises(GitError, match="timed out"):
            GitProvider.get_changed_files("/fake/repo", "HEAD")


def test_real_git_diff_with_spaces_and_renames(tmp_path):
    import subprocess

    repo = tmp_path / "spaces_repo"
    repo.mkdir()
    subprocess.run(["git", "init"], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.name", "Test"], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "t@example.com"], cwd=repo, check=True, capture_output=True)

    sub = repo / "pkg dir"
    sub.mkdir()
    body = "def helper_one():\n    return 1\n\ndef helper_two():\n    return 2\n\ndef a():\n    return 1\n"
    (sub / "old mod.py").write_text(body, encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=repo, check=True, capture_output=True)

    subprocess.run(["git", "mv", "pkg dir/old mod.py", "pkg dir/new mod.py"], cwd=repo, check=True, capture_output=True)
    (sub / "new mod.py").write_text(body.replace("return 1\n", "return 99\n", 1), encoding="utf-8")
    subprocess.run(["git", "add", "."], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "rename"], cwd=repo, check=True, capture_output=True)

    assert GitProvider.ref_exists(str(repo), "HEAD~1") is True
    assert GitProvider.ref_exists(str(repo), "nonexistent_branch_xyz") is False

    changes = GitProvider.get_changed_files(str(repo), "HEAD~1", "HEAD")
    assert len(changes) == 1
    assert changes[0].change_type == ChangeType.RENAMED
    assert changes[0].old_path == "pkg dir/old mod.py"
    assert changes[0].path == "pkg dir/new mod.py"
