import ast
from collections.abc import Iterable
from pathlib import Path

def normalize_file_path(file_path: Path) -> str:
    """Store paths in a stable, OS-independent form."""
    return Path(file_path).as_posix()


def uses_src_layout(file_paths: Iterable[str]) -> bool:
    """Return True when the repository uses a `src/` source root without `src/__init__.py`."""
    posix_paths = {Path(path).as_posix() for path in file_paths}
    has_src_files = any(path.startswith("src/") for path in posix_paths)
    has_src_init = "src/__init__.py" in posix_paths
    return has_src_files and not has_src_init


def module_name_from_relative_path(
    relative_path: str,
    strip_src_root: bool = False,
) -> str:
    """
    Map a repository-relative Python file to a dotted module name.

    examples:
        payment.py                  -> payment
        services/payment_service.py -> services.payment_service
        pkg/__init__.py             -> pkg
        src/pkg/db.py (src root)    -> pkg.db
    """
    path = Path(relative_path)
    parts = list(path.with_suffix("").parts)
    if strip_src_root and parts and parts[0] == "src":
        parts = parts[1:]
    if parts and parts[-1] == "__init__":
        parts = parts[:-1]
    return ".".join(parts)


def _expr_text(node: ast.AST) -> str:
    try:
        return ast.unparse(node)
    except Exception:
        return "<expr>"


def _attribute_chain(node: ast.AST) -> list[str] | None:
    """Turn Name / Attribute into ['services', 'payment_service', 'process']."""
    parts: list[str] = []
    current = node
    while isinstance(current, ast.Attribute):
        parts.append(current.attr)
        current = current.value
    if isinstance(current, ast.Name):
        parts.append(current.id)
        parts.reverse()
        return parts
    return None
