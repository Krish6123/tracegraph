from app.analysis.engine import analyze_repository
from app.analysis.impact import analyze_impact


def test_impact_analysis_on_sample_process_payment(sample_project_dir):
    result = analyze_repository(str(sample_project_dir))
    process_payment = result.entity_by_name("process_payment", entity_type="function")
    assert process_payment is not None

    report = analyze_impact(result.graph, process_payment.id)

    assert report.selected_entity.name == "process_payment"

    direct_dep_names = {entity.name for entity in report.direct_dependencies}
    indirect_dep_names = {entity.name for entity in report.indirect_dependencies}
    direct_dependent_names = {entity.name for entity in report.direct_dependents}
    indirect_dependent_names = {entity.name for entity in report.indirect_dependents}

    assert "save_transaction" in direct_dep_names
    assert "save_transaction" not in indirect_dep_names
    assert "create_order" in direct_dependent_names
    assert "main" in indirect_dependent_names
    assert "main" not in direct_dependent_names
    assert "payment.py" not in direct_dependent_names
    assert "orders.py" not in indirect_dependent_names


def test_impact_excludes_structural_parents_and_tracks_dependency_hops(tmp_path):
    (tmp_path / "db.py").write_text("def persist():\n    return True\n", encoding="utf-8")
    (tmp_path / "payment.py").write_text(
        "from db import persist\n\n"
        "class PaymentService:\n"
        "    def charge_card(self):\n"
        "        persist()\n",
        encoding="utf-8",
    )
    (tmp_path / "checkout.py").write_text(
        "from payment import PaymentService\n\n"
        "def submit_payment():\n"
        "    svc = PaymentService()\n"
        "    svc.charge_card()\n",
        encoding="utf-8",
    )
    (tmp_path / "api.py").write_text(
        "from checkout import submit_payment\n\n"
        "def handle_request():\n"
        "    submit_payment()\n",
        encoding="utf-8",
    )

    result = analyze_repository(str(tmp_path))

    # CONTAINS edges remain in the complete graph
    contains_edges = [r for r in result.relationships if r.relationship_type == "CONTAINS"]
    assert contains_edges

    charge_card = result.entity_by_name("PaymentService.charge_card", entity_type="function")
    assert charge_card is not None
    report = analyze_impact(result.graph, charge_card.id)

    direct_dep_names = {e.name for e in report.direct_dependencies}
    indirect_dep_names = {e.name for e in report.indirect_dependencies}
    direct_dependent_names = {e.name for e in report.direct_dependents}
    indirect_dependent_names = {e.name for e in report.indirect_dependents}

    assert direct_dep_names == {"persist"}
    assert indirect_dep_names == set()
    assert direct_dependent_names == {"submit_payment"}
    assert indirect_dependent_names == {"handle_request"}
    assert "PaymentService" not in direct_dependent_names | indirect_dependent_names
    assert "payment.py" not in direct_dependent_names | indirect_dependent_names

    # Class instantiation & file import checks
    payment_cls = result.entity_by_name("PaymentService", entity_type="class")
    assert payment_cls is not None
    cls_report = analyze_impact(result.graph, payment_cls.id)
    assert {e.name for e in cls_report.direct_dependents} == {"submit_payment"}
    assert {e.name for e in cls_report.indirect_dependents} == {"handle_request"}

    payment_file = result.entity_by_name("payment.py", entity_type="file")
    assert payment_file is not None
    file_report = analyze_impact(result.graph, payment_file.id)
    assert {e.name for e in file_report.direct_dependencies} == {"db.py"}
    assert {e.name for e in file_report.direct_dependents} == {"checkout.py"}
    assert {e.name for e in file_report.indirect_dependents} == {"api.py"}


def test_impact_uses_graph_traversal_not_hardcoded_names(tmp_path):
    (tmp_path / "alpha.py").write_text(
        "def alpha():\n    return 1\n",
        encoding="utf-8",
    )
    (tmp_path / "beta.py").write_text(
        "from alpha import alpha\n"
        "\n"
        "def beta():\n"
        "    alpha()\n",
        encoding="utf-8",
    )
    (tmp_path / "gamma.py").write_text(
        "from beta import beta\n"
        "\n"
        "def gamma():\n"
        "    beta()\n",
        encoding="utf-8",
    )

    result = analyze_repository(str(tmp_path))
    alpha = result.entity_by_name("alpha", entity_type="function")
    report = analyze_impact(result.graph, alpha.id)

    assert {entity.name for entity in report.direct_dependents} >= {"beta"}
    assert {entity.name for entity in report.indirect_dependents} >= {"gamma"}


def test_cyclic_repository_impact_terminates(tmp_path):
    (tmp_path / "left.py").write_text(
        "from right import go_right\n"
        "\n"
        "def go_left():\n"
        "    go_right()\n",
        encoding="utf-8",
    )
    (tmp_path / "right.py").write_text(
        "from left import go_left\n"
        "\n"
        "def go_right():\n"
        "    go_left()\n",
        encoding="utf-8",
    )

    result = analyze_repository(str(tmp_path))
    go_left = result.entity_by_name("go_left", entity_type="function")
    report = analyze_impact(result.graph, go_left.id)

    names = {
        entity.name
        for entity in (
            report.direct_dependencies
            + report.indirect_dependencies
            + report.direct_dependents
            + report.indirect_dependents
        )
    }
    assert "go_right" in names
    assert report.selected_entity.name == "go_left"
