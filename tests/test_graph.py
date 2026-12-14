from app.graph.dependency_graph import DependencyGraph
from app.models.entity import CLASS, FILE, FUNCTION, Entity
from app.models.relationship import CALLS, CONTAINS, IMPORTS, INSTANTIATES, Relationship


def _entity(node_id: str, name: str) -> Entity:
    return Entity(
        id=node_id,
        name=name,
        entity_type="function",
        file_path=f"{name}.py",
        line_number=1,
    )


def _edge(source: str, target: str) -> Relationship:
    return Relationship(
        source_id=source,
        target_id=target,
        relationship_type=CALLS,
    )


def _sample_graph() -> DependencyGraph:
    graph = DependencyGraph()
    for name in ("a", "b", "c"):
        graph.add_node(_entity(name, name))
    graph.add_edge(_edge("a", "b"))
    graph.add_edge(_edge("b", "c"))
    return graph


def test_add_node_and_edge():
    graph = _sample_graph()
    assert len(graph.nodes()) == 3
    assert len(graph.edges()) == 2
    assert graph.get_node("a").name == "a"


def test_duplicate_node_and_edge_are_ignored():
    graph = _sample_graph()
    graph.add_node(_entity("a", "a"))
    graph.add_edge(_edge("a", "b"))
    assert len(graph.nodes()) == 3
    assert len(graph.edges()) == 2


def test_forward_and_reverse_neighbors():
    graph = _sample_graph()
    assert graph.forward_neighbors("a") == ["b"]
    assert graph.forward_neighbors("b") == ["c"]
    assert graph.reverse_neighbors("c") == ["b"]
    assert graph.reverse_neighbors("b") == ["a"]
    assert graph.reverse_neighbors("a") == []


def test_forward_and_reverse_graph():
    graph = _sample_graph()
    assert graph.forward_graph()["a"] == ["b"]
    assert graph.forward_graph()["c"] == []
    assert graph.reverse_graph()["c"] == ["b"]
    assert graph.reverse_graph()["a"] == []


def test_dfs_and_bfs_order():
    graph = DependencyGraph()
    for name in ("a", "b", "c", "d"):
        graph.add_node(_entity(name, name))
    graph.add_edge(_edge("a", "b"))
    graph.add_edge(_edge("a", "c"))
    graph.add_edge(_edge("b", "d"))
    graph.add_edge(_edge("c", "d"))

    dfs = graph.traverse("a", direction="forward", algorithm="dfs")
    bfs = graph.traverse("a", direction="forward", algorithm="bfs")

    assert dfs[0] == "b"
    assert set(dfs) == {"b", "c", "d"}
    assert bfs == ["b", "c", "d"]


def test_direct_vs_indirect_dependencies():
    graph = _sample_graph()
    assert graph.direct_dependencies("a") == ["b"]
    assert graph.indirect_dependencies("a") == ["c"]
    assert graph.direct_dependents("c") == ["b"]
    assert graph.indirect_dependents("c") == ["a"]


def test_cyclic_dependencies_do_not_loop_forever():
    graph = DependencyGraph()
    graph.add_node(_entity("a", "a"))
    graph.add_node(_entity("b", "b"))
    graph.add_edge(_edge("a", "b"))
    graph.add_edge(_edge("b", "a"))

    forward = graph.traverse("a", direction="forward", algorithm="dfs")
    reverse = graph.traverse("a", direction="reverse", algorithm="bfs")

    assert forward == ["b"]
    assert reverse == ["b"]
    assert "a" not in forward


def test_contains_retained_in_graph_but_excluded_from_dependency_traversal():
    graph = DependencyGraph()
    file_ent = Entity("file:payment.py", "payment.py", FILE, "payment.py", 1)
    cls_ent = Entity("class:payment.py:PaymentService:2", "PaymentService", CLASS, "payment.py", 2, parent_id=file_ent.id)
    method_ent = Entity("function:payment.py:PaymentService.charge_card:3", "PaymentService.charge_card", FUNCTION, "payment.py", 3, parent_id=cls_ent.id)
    caller_ent = Entity("function:orders.py:submit_order:5", "submit_order", FUNCTION, "orders.py", 5)
    callee_ent = Entity("function:db.py:save:1", "save", FUNCTION, "db.py", 1)
    helper_ent = Entity("function:db.py:flush:5", "flush", FUNCTION, "db.py", 5)

    for entity in (file_ent, cls_ent, method_ent, caller_ent, callee_ent, helper_ent):
        graph.add_node(entity)

    graph.add_edge(Relationship(file_ent.id, cls_ent.id, CONTAINS))
    graph.add_edge(Relationship(cls_ent.id, method_ent.id, CONTAINS))
    graph.add_edge(Relationship(caller_ent.id, method_ent.id, CALLS))
    graph.add_edge(Relationship(method_ent.id, callee_ent.id, CALLS))
    graph.add_edge(Relationship(callee_ent.id, helper_ent.id, CALLS))

    # CONTAINS stays in the graph for structural display
    assert any(r.relationship_type == CONTAINS for r in graph.edges())
    assert cls_ent.id in graph.forward_neighbors(file_ent.id)
    assert method_ent.id in graph.forward_neighbors(cls_ent.id)
    assert cls_ent.id in graph.reverse_neighbors(method_ent.id)

    # Dependency traversal follows CALLS/IMPORTS/INSTANTIATES only
    assert graph.direct_dependents(method_ent.id) == [caller_ent.id]
    assert graph.indirect_dependents(method_ent.id) == []
    assert graph.direct_dependencies(method_ent.id) == [callee_ent.id]
    assert graph.indirect_dependencies(method_ent.id) == [helper_ent.id]
    assert graph.direct_dependencies(file_ent.id) == []
    assert graph.indirect_dependencies(file_ent.id) == []


def test_dependency_traversal_handles_cycles_without_duplicates():
    graph = DependencyGraph()
    a = _entity("a", "a")
    b = _entity("b", "b")
    c = _entity("c", "c")
    container = Entity("file:mod.py", "mod.py", FILE, "mod.py", 1)
    for node in (container, a, b, c):
        graph.add_node(node)

    graph.add_edge(Relationship(container.id, a.id, CONTAINS))
    graph.add_edge(Relationship(a.id, b.id, CALLS))
    graph.add_edge(Relationship(a.id, c.id, IMPORTS))
    graph.add_edge(Relationship(b.id, c.id, INSTANTIATES))
    graph.add_edge(Relationship(c.id, a.id, CALLS))

    assert graph.direct_dependencies("a") == ["b", "c"]
    assert graph.indirect_dependencies("a") == []
    assert graph.direct_dependents("a") == ["c"]
    assert graph.indirect_dependents("a") == ["b"]
