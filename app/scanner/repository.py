import os
from pathlib import Path

from app.parser.utils import module_name_from_relative_path, uses_src_layout


# Skip generated / environment trees so nested package scans stay on source.
_SKIP_DIR_NAMES = {
    "__pycache__",
    ".git",
    ".venv",
    "venv",
    ".tox",
    "site-packages",
}


class RepositoryAccessError(Exception):
    """Raised when a requested path violates allowed workspace boundaries."""


def _is_skipped(path: Path) -> bool:
    return any(part in _SKIP_DIR_NAMES for part in path.parts)


def get_allowed_root(allowed_root: str | None = None) -> Path | None:
    """
    Resolve TRACEGRAPH_ALLOWED_ROOT when configured.
    Returns None when unset so local non-Docker workflows remain unconstrained.
    """
    raw = os.getenv("TRACEGRAPH_ALLOWED_ROOT", "") if allowed_root is None else allowed_root
    trimmed = raw.strip()
    if not trimmed:
        return None
    root = Path(trimmed).resolve(strict=False)
    if not root.exists() or not root.is_dir():
        raise RepositoryAccessError("Configured allowed repository root is unavailable")
    return root


def _is_within_root(path: Path, root: Path) -> bool:
    try:
        resolved = path.resolve(strict=True)
    except OSError:
        return False
    return resolved.is_file() and resolved.is_relative_to(root)


def validate_repository_path(
    repository_path: str,
    allowed_root: str | None = None,
) -> Path:
    """
    Validate and canonicalize a repository directory path, enforcing TRACEGRAPH_ALLOWED_ROOT
    when configured and blocking symlink escapes outside that boundary.
    """
    if not repository_path or not repository_path.strip():
        raise ValueError("Repository path must not be empty")

    root = get_allowed_root(allowed_root)
    candidate = Path(repository_path)
    resolved_candidate = candidate.resolve(strict=False)

    if root is not None and not resolved_candidate.is_relative_to(root):
        raise RepositoryAccessError("Repository path is outside the allowed workspace root")

    if not candidate.exists():
        raise FileNotFoundError("Repository path does not exist")

    resolved = candidate.resolve(strict=True)
    if root is not None and not resolved.is_relative_to(root):
        raise RepositoryAccessError("Repository path is outside the allowed workspace root")

    if not resolved.is_dir():
        raise NotADirectoryError("Path is not a directory")

    return resolved


def find_python_files(
    repository_path: str,
    allowed_root: str | None = None,
) -> list[Path]:
    """
    Find all Python files inside a validated repository root, ignoring symlinks
    that escape the repository root directory.
    """
    resolved_repo = validate_repository_path(repository_path, allowed_root=allowed_root)

    python_files = [
        path
        for path in resolved_repo.rglob("*.py")
        if not _is_skipped(path) and _is_within_root(path, resolved_repo)
    ]

    return sorted(python_files)


def relative_python_paths(
    repository_path: str,
    allowed_root: str | None = None,
) -> list[str]:
    """Repository-relative posix paths for every scanned Python file."""
    repository = validate_repository_path(repository_path, allowed_root=allowed_root)
    paths: list[str] = []
    for file_path in find_python_files(str(repository), allowed_root=allowed_root):
        try:
            relative = file_path.resolve().relative_to(repository).as_posix()
        except ValueError:
            relative = file_path.as_posix()
        paths.append(relative)
    return paths


def find_python_packages(
    repository_path: str,
    allowed_root: str | None = None,
) -> list[str]:
    """
    Dotted package names inferred from directories that contain __init__.py.

    This is structural discovery only; nothing is imported or executed.
    """
    rel_paths = relative_python_paths(repository_path, allowed_root=allowed_root)
    strip_src = uses_src_layout(rel_paths)
    packages: set[str] = set()
    for relative in rel_paths:
        path = Path(relative)
        if path.name != "__init__.py":
            continue
        module_name = module_name_from_relative_path(relative, strip_src_root=strip_src)
        if module_name:
            packages.add(module_name)
    return sorted(packages)
