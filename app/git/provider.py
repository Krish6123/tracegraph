import logging
import subprocess

from app.git.models import ChangeType, FileChange

logger = logging.getLogger("tracegraph.git")

GIT_SUBPROCESS_TIMEOUT_SECONDS = 30


class GitError(Exception):
    pass


def _validate_git_ref(ref: str) -> str:
    """Reject empty, control-character, NUL-containing, or flag-like Git refs."""
    if not ref or not ref.strip():
        raise GitError("Git reference cannot be empty")
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in ref):
        raise GitError("Invalid Git reference: contains control characters")
    clean = ref.strip()
    if clean.startswith("-"):
        raise GitError("Invalid Git reference: cannot start with '-'")
    return clean


def _run_git(
    args: list[str],
    repo_path: str,
    *,
    check: bool = False,
    timeout: int = GIT_SUBPROCESS_TIMEOUT_SECONDS,
) -> subprocess.CompletedProcess[str]:
    """Execute a Git CLI command cleanly with shell=False and explicit timeout."""
    try:
        return subprocess.run(
            ["git", *args],
            cwd=repo_path,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=check,
        )
    except subprocess.TimeoutExpired:
        raise GitError(f"Git command timed out after {timeout} seconds")
    except FileNotFoundError:
        raise GitError("Git executable not found")
    except OSError as e:
        raise GitError(f"Failed to execute Git: {e}")


class GitProvider:
    @staticmethod
    def validate_ref(ref: str) -> str:
        """Public wrapper for validating a user-supplied Git reference."""
        return _validate_git_ref(ref)

    @staticmethod
    def is_git_repository(repo_path: str) -> bool:
        """Check if repo_path is inside a git repository."""
        try:
            result = _run_git(["rev-parse", "--is-inside-work-tree"], repo_path)
            return result.returncode == 0 and result.stdout.strip() == "true"
        except GitError:
            raise
        except Exception as e:
            logger.warning("Unexpected error checking git repository: %s", e)
            return False

    @staticmethod
    def is_git_repository_root(repo_path: str) -> bool:
        """Check if repo_path is the root of a git working tree."""
        result = _run_git(["rev-parse", "--is-inside-work-tree", "--show-prefix"], repo_path)

        if result.returncode != 0:
            stderr = (result.stderr or "").strip()
            if "not a git repository" in stderr.lower():
                return False
            detail = stderr or f"git exited with code {result.returncode}"
            raise GitError(f"Failed to inspect Git repository: {detail}")

        stdout = result.stdout or ""
        lines = stdout.splitlines()
        if not lines:
            raise GitError("Unexpected empty output from git rev-parse")

        if len(lines) != 2:
            raise GitError(f"Unexpected output from git rev-parse: {stdout.strip()}")

        inside_work_tree = lines[0].strip()
        if inside_work_tree not in {"true", "false"}:
            raise GitError(f"Unexpected output from git rev-parse: {stdout.strip()}")

        prefix = lines[1]
        return inside_work_tree == "true" and prefix == ""

    @staticmethod
    def ref_exists(repo_path: str, ref: str) -> bool:
        """Check if a validated git ref exists in the repository."""
        clean_ref = _validate_git_ref(ref)
        result = _run_git(
            ["rev-parse", "--verify", "--quiet", "--end-of-options", f"{clean_ref}^{{commit}}"],
            repo_path,
        )
        if result.returncode == 0:
            return True
        result = _run_git(
            ["rev-parse", "--verify", "--quiet", "--end-of-options", clean_ref],
            repo_path,
        )
        return result.returncode == 0

    @staticmethod
    def _parse_status_paths(stdout: str) -> list[str]:
        """Parse NUL-separated paths from `git status --porcelain=v1 -z`."""
        if not stdout:
            return []

        tokens = stdout.split("\0")
        paths: list[str] = []
        i = 0
        while i < len(tokens):
            entry = tokens[i]
            if not entry:
                i += 1
                continue

            if len(entry) < 4 or entry[2] != " ":
                raise GitError(f"Unexpected output from git status: {entry!r}")

            xy = entry[:2]
            paths.append(entry[3:])

            if "R" in xy or "C" in xy:
                if i + 1 >= len(tokens) or not tokens[i + 1]:
                    raise GitError(f"Incomplete rename/copy entry in git status: {entry!r}")
                paths.append(tokens[i + 1])
                i += 2
            else:
                i += 1

        return paths

    @staticmethod
    def _parse_diff_name_status_z(stdout: str) -> list[FileChange]:
        """Parse NUL-delimited `git diff --name-status -z` output cleanly."""
        if not stdout:
            return []

        tokens = stdout.split("\0")
        changes: list[FileChange] = []
        i = 0
        while i < len(tokens):
            status = tokens[i]
            if not status:
                i += 1
                continue

            if status.startswith(("R", "C")):
                if i + 2 >= len(tokens) or not tokens[i + 1] or not tokens[i + 2]:
                    raise GitError(f"Incomplete rename/copy entry in git diff: {status!r}")
                old_path = tokens[i + 1]
                new_path = tokens[i + 2]
                if status.startswith("R"):
                    changes.append(FileChange(ChangeType.RENAMED, new_path, old_path=old_path))
                else:
                    changes.append(FileChange(ChangeType.ADDED, new_path))
                i += 3
                continue

            if i + 1 >= len(tokens) or not tokens[i + 1]:
                raise GitError(f"Incomplete diff entry in git diff: {status!r}")
            file_path = tokens[i + 1]
            if status.startswith("M"):
                changes.append(FileChange(ChangeType.MODIFIED, file_path))
            elif status.startswith("A"):
                changes.append(FileChange(ChangeType.ADDED, file_path))
            elif status.startswith("D"):
                changes.append(FileChange(ChangeType.DELETED, file_path))
            i += 2

        return changes

    @staticmethod
    def has_uncommitted_changes(repo_path: str) -> bool:
        """Return whether the repository has staged, unstaged, or untracked Python file changes."""
        try:
            result = _run_git(
                ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
                repo_path,
                check=True,
            )
        except subprocess.CalledProcessError as e:
            detail = (e.stderr or "").strip() or f"git exited with code {e.returncode}"
            raise GitError(f"Failed to inspect Git working tree: {detail}")

        changed_paths = GitProvider._parse_status_paths(result.stdout or "")
        return any(path.endswith(".py") for path in changed_paths)

    @staticmethod
    def get_current_commit(repo_path: str) -> str:
        """Get the current commit hash (HEAD)."""
        try:
            result = _run_git(["rev-parse", "HEAD"], repo_path, check=True)
            return result.stdout.strip()
        except subprocess.CalledProcessError as e:
            raise GitError(f"Failed to get current commit: {(e.stderr or '').strip()}")

    @staticmethod
    def get_changed_files(
        repo_path: str, base_ref: str, target_ref: str | None = None
    ) -> list[FileChange]:
        """
        Get list of changed files between base_ref and target_ref.
        If target_ref is None, compares base_ref against the working tree.
        """
        clean_base = _validate_git_ref(base_ref)
        args = ["diff", "--name-status", "-z", "--end-of-options", clean_base]
        if target_ref is not None:
            clean_target = _validate_git_ref(target_ref)
            args.append(clean_target)
        args.append("--")

        try:
            result = _run_git(args, repo_path, check=True)
        except subprocess.CalledProcessError as e:
            raise GitError(f"Failed to diff git references: {(e.stderr or '').strip()}")

        changes = GitProvider._parse_diff_name_status_z(result.stdout or "")

        if target_ref is None:
            try:
                untracked_result = _run_git(
                    ["ls-files", "-z", "--others", "--exclude-standard"],
                    repo_path,
                    check=True,
                )
                for path in (untracked_result.stdout or "").split("\0"):
                    if path:
                        changes.append(FileChange(ChangeType.ADDED, path))
            except subprocess.CalledProcessError as e:
                logger.warning("Failed to list untracked git files: %s", (e.stderr or "").strip())

        return changes
