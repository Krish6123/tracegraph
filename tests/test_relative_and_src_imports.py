from pathlib import Path

from app.analysis.engine import analyze_repository
from app.models.relationship import CALLS, IMPORTS, INSTANTIATES


def _write_files(root: Path, files: dict[str, str]) -> None:
    for rel_path, content in files.items():
        target = root / rel_path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")


def _edges_by_type(result, rel_type: str) -> set[tuple[str, str]]:
    entities = {e.id: e for e in result.entities}
    return {
        (entities[rel.source_id].name, entities[rel.target_id].name)
        for rel in result.relationships
        if rel.relationship_type == rel_type
    }


def _file_import_paths(result) -> set[tuple[str, str]]:
    entities = {e.id: e for e in result.entities}
    return {
        (entities[rel.source_id].file_path, entities[rel.target_id].file_path)
        for rel in result.relationships
        if rel.relationship_type == IMPORTS
    }


def test_single_dot_relative_import(tmp_path):
    _write_files(
        tmp_path,
        {
            "my_pkg/__init__.py": "",
            "my_pkg/database.py": "def connect():\n    return True\n",
            "my_pkg/payment.py": (
                "from .database import connect\n\n"
                "def process_payment():\n"
                "    connect()\n"
            ),
        },
    )

    result = analyze_repository(str(tmp_path))
    assert ("my_pkg/payment.py", "my_pkg/database.py") in _file_import_paths(result)
    assert ("process_payment", "connect") in _edges_by_type(result, CALLS)


def test_double_dot_relative_import(tmp_path):
    _write_files(
        tmp_path,
        {
            "my_pkg/__init__.py": "",
            "my_pkg/utils/__init__.py": "",
            "my_pkg/utils/helpers.py": "def validate():\n    return True\n",
            "my_pkg/services/__init__.py": "",
            "my_pkg/services/payment.py": (
                "from ..utils.helpers import validate\n\n"
                "def charge():\n"
                "    validate()\n"
            ),
        },
    )

    result = analyze_repository(str(tmp_path))
    assert (
        "my_pkg/services/payment.py",
        "my_pkg/utils/helpers.py",
    ) in _file_import_paths(result)
    assert ("charge", "validate") in _edges_by_type(result, CALLS)


def test_from_dot_import_module_and_attribute_call(tmp_path):
    _write_files(
        tmp_path,
        {
            "my_pkg/__init__.py": "",
            "my_pkg/payment.py": (
                "class Gateway:\n"
                "    def send(self):\n"
                "        pass\n\n"
                "def pay():\n"
                "    return 1\n"
            ),
            "my_pkg/orders.py": (
                "from . import payment\n\n"
                "def create_order():\n"
                "    payment.pay()\n"
                "    gw = payment.Gateway()\n"
                "    gw.send()\n"
            ),
        },
    )

    result = analyze_repository(str(tmp_path))
    assert ("my_pkg/orders.py", "my_pkg/payment.py") in _file_import_paths(result)
    calls = _edges_by_type(result, CALLS)
    instantiates = _edges_by_type(result, INSTANTIATES)
    assert ("create_order", "pay") in calls
    assert ("create_order", "Gateway") in instantiates
    assert ("create_order", "Gateway.send") in calls


def test_relative_imports_involving_init_py(tmp_path):
    _write_files(
        tmp_path,
        {
            "my_pkg/__init__.py": (
                "from .database import connect\n"
                "from . import payment\n\n"
                "def pkg_helper():\n"
                "    connect()\n"
                "    payment.pay()\n"
            ),
            "my_pkg/database.py": "def connect():\n    pass\n",
            "my_pkg/payment.py": "def pay():\n    pass\n",
            "my_pkg/orders.py": (
                "from . import pkg_helper\n\n"
                "def run():\n"
                "    pkg_helper()\n"
            ),
        },
    )

    result = analyze_repository(str(tmp_path))
    imports = _file_import_paths(result)
    calls = _edges_by_type(result, CALLS)

    assert ("my_pkg/__init__.py", "my_pkg/database.py") in imports
    assert ("my_pkg/__init__.py", "my_pkg/payment.py") in imports
    assert ("my_pkg/orders.py", "my_pkg/__init__.py") in imports

    assert ("pkg_helper", "connect") in calls
    assert ("pkg_helper", "pay") in calls
    assert ("run", "pkg_helper") in calls


def test_multi_level_nested_packages_three_dots(tmp_path):
    _write_files(
        tmp_path,
        {
            "app_pkg/__init__.py": "",
            "app_pkg/common/__init__.py": "",
            "app_pkg/common/config.py": "def load():\n    return {}\n",
            "app_pkg/sub/__init__.py": "",
            "app_pkg/sub/deep/__init__.py": "",
            "app_pkg/sub/deep/worker.py": (
                "from ...common import config\n\n"
                "def run_worker():\n"
                "    config.load()\n"
            ),
        },
    )

    result = analyze_repository(str(tmp_path))
    assert (
        "app_pkg/sub/deep/worker.py",
        "app_pkg/common/config.py",
    ) in _file_import_paths(result)
    assert ("run_worker", "load") in _edges_by_type(result, CALLS)


def test_src_layout_absolute_imports_and_package_discovery(tmp_path):
    _write_files(
        tmp_path,
        {
            "src/my_package/__init__.py": "",
            "src/my_package/database.py": "def connect():\n    return True\n",
            "src/my_package/payment.py": (
                "from my_package.database import connect\n\n"
                "def process():\n"
                "    connect()\n"
            ),
            "tests/test_payment.py": (
                "from my_package.payment import process\n\n"
                "def test_process():\n"
                "    process()\n"
            ),
        },
    )

    result = analyze_repository(str(tmp_path))
    assert result.packages == ["my_package"]
    assert "src.my_package" not in result.packages

    imports = _file_import_paths(result)
    calls = _edges_by_type(result, CALLS)
    assert (
        "src/my_package/payment.py",
        "src/my_package/database.py",
    ) in imports
    assert (
        "tests/test_payment.py",
        "src/my_package/payment.py",
    ) in imports
    assert ("process", "connect") in calls
    assert ("test_process", "process") in calls


def test_src_layout_does_not_treat_src_as_package_prefix(tmp_path):
    _write_files(
        tmp_path,
        {
            "src/my_package/__init__.py": "",
            "src/my_package/database.py": "def connect():\n    return True\n",
            "tests/bad_import.py": (
                "from src.my_package.database import connect\n\n"
                "def run():\n"
                "    connect()\n"
            ),
        },
    )

    result = analyze_repository(str(tmp_path))
    assert _file_import_paths(result) == set()
    assert _edges_by_type(result, CALLS) == set()


def test_relative_imports_inside_src_layout(tmp_path):
    _write_files(
        tmp_path,
        {
            "src/my_package/__init__.py": "",
            "src/my_package/utils/__init__.py": "",
            "src/my_package/utils/helpers.py": "def validate():\n    return True\n",
            "src/my_package/database.py": "def connect():\n    return True\n",
            "src/my_package/services/__init__.py": "",
            "src/my_package/services/payment.py": (
                "from ..database import connect\n"
                "from ..utils.helpers import validate\n"
                "from . import billing\n\n"
                "def pay():\n"
                "    validate()\n"
                "    connect()\n"
                "    billing.record()\n"
            ),
            "src/my_package/services/billing.py": "def record():\n    pass\n",
            "src/other.py": "def leak():\n    pass\n",
            "src/my_package/escape.py": (
                "from ..other import leak\n\n"
                "def try_escape():\n"
                "    leak()\n"
            ),
        },
    )

    result = analyze_repository(str(tmp_path))
    imports = _file_import_paths(result)
    calls = _edges_by_type(result, CALLS)

    assert (
        "src/my_package/services/payment.py",
        "src/my_package/database.py",
    ) in imports
    assert (
        "src/my_package/services/payment.py",
        "src/my_package/utils/helpers.py",
    ) in imports
    assert (
        "src/my_package/services/payment.py",
        "src/my_package/services/billing.py",
    ) in imports

    assert ("pay", "validate") in calls
    assert ("pay", "connect") in calls
    assert ("pay", "record") in calls

    # `from ..other import leak` in src/my_package/escape.py exceeds top-level package
    assert ("src/my_package/escape.py", "src/other.py") not in imports
    assert ("try_escape", "leak") not in calls


def test_flat_layout_and_explicit_src_package_still_work(tmp_path):
    _write_files(
        tmp_path,
        {
            "src/__init__.py": "",
            "src/my_package/__init__.py": "",
            "src/my_package/database.py": "def connect():\n    pass\n",
            "runner.py": (
                "from src.my_package.database import connect\n\n"
                "def main():\n"
                "    connect()\n"
            ),
        },
    )

    result = analyze_repository(str(tmp_path))
    assert result.packages == ["src", "src.my_package"]
    assert ("runner.py", "src/my_package/database.py") in _file_import_paths(result)
    assert ("main", "connect") in _edges_by_type(result, CALLS)


def test_unresolved_relative_imports_are_not_guessed(tmp_path):
    _write_files(
        tmp_path,
        {
            "my_pkg/__init__.py": "",
            "my_pkg/mod.py": (
                "from .nonexistent import missing_fn\n"
                "from ...too_deep import other_fn\n\n"
                "def run():\n"
                "    missing_fn()\n"
                "    other_fn()\n"
            ),
            "top_level.py": (
                "from .my_pkg import mod\n\n"
                "def top():\n"
                "    pass\n"
            ),
            "elsewhere.py": "def missing_fn():\n    pass\n",
        },
    )

    result = analyze_repository(str(tmp_path))
    assert _file_import_paths(result) == set()
    assert _edges_by_type(result, CALLS) == set()


def test_ambiguous_module_paths_are_not_guessed(tmp_path):
    _write_files(
        tmp_path,
        {
            "src/dup_pkg/__init__.py": "",
            "src/dup_pkg/database.py": "def connect():\n    pass\n",
            "dup_pkg/__init__.py": "",
            "dup_pkg/database.py": "def connect():\n    pass\n",
            "consumer.py": (
                "from dup_pkg.database import connect\n\n"
                "def main():\n"
                "    connect()\n"
            ),
        },
    )

    result = analyze_repository(str(tmp_path))
    assert _file_import_paths(result) == set()
    assert _edges_by_type(result, CALLS) == set()
