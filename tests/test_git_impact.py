import pytest
from app.graph.dependency_graph import DependencyGraph
from app.models.entity import Entity, make_entity_id, CLASS, FILE, FUNCTION
from app.models.relationship import CALLS, CONTAINS, IMPORTS, INSTANTIATES, Relationship
from app.git.models import FileChange, ChangeType
from app.analysis.git_impact import analyze_git_impact

def test_analyze_git_impact():
    graph = DependencyGraph()
    
    # file1.py has a function
    f1_id = make_entity_id(FILE, "file1.py")
    graph.add_node(Entity(id=f1_id, name="file1.py", entity_type=FILE, file_path="file1.py", line_number=1))
    
    func1_id = make_entity_id(FUNCTION, "file1.py", "func1", 2)
    graph.add_node(Entity(id=func1_id, name="func1", entity_type=FUNCTION, file_path="file1.py", line_number=2, parent_id=f1_id))
    
    # file2.py depends on func1
    f2_id = make_entity_id(FILE, "file2.py")
    graph.add_node(Entity(id=f2_id, name="file2.py", entity_type=FILE, file_path="file2.py", line_number=1))
    
    func2_id = make_entity_id(FUNCTION, "file2.py", "func2", 2)
    graph.add_node(Entity(id=func2_id, name="func2", entity_type=FUNCTION, file_path="file2.py", line_number=2, parent_id=f2_id))
    
    graph.add_edge(Relationship(source_id=func2_id, target_id=func1_id, relationship_type="CALLS"))
    
    # file3.py depends on func2
    f3_id = make_entity_id(FILE, "file3.py")
    graph.add_node(Entity(id=f3_id, name="file3.py", entity_type=FILE, file_path="file3.py", line_number=1))
    
    func3_id = make_entity_id(FUNCTION, "file3.py", "func3", 2)
    graph.add_node(Entity(id=func3_id, name="func3", entity_type=FUNCTION, file_path="file3.py", line_number=2, parent_id=f3_id))
    
    graph.add_edge(Relationship(source_id=func3_id, target_id=func2_id, relationship_type="CALLS"))
    
    changes = [
        FileChange(ChangeType.MODIFIED, "file1.py"),
        FileChange(ChangeType.ADDED, "new_file.py"),
        FileChange(ChangeType.DELETED, "file4_missing.py"),
    ]
    
    report = analyze_git_impact(graph, changes)
    
    assert len(report.changes) == 3
    
    mapped_ids = {e.id for e in report.mapped_entities}
    assert mapped_ids == {f1_id, func1_id}
    
    affected_ids = {e.id for e in report.potentially_affected_dependents}
    # func1 dependents are func2 (direct) and func3 (indirect)
    assert func2_id in affected_ids
    assert func3_id in affected_ids

def test_rename_impact():
    graph = DependencyGraph()
    old_id = make_entity_id(FILE, "old.py")
    graph.add_node(Entity(id=old_id, name="old.py", entity_type=FILE, file_path="old.py", line_number=1))
    
    dep_id = make_entity_id(FILE, "dep.py")
    graph.add_node(Entity(id=dep_id, name="dep.py", entity_type=FILE, file_path="dep.py", line_number=1))
    graph.add_edge(Relationship(source_id=dep_id, target_id=old_id, relationship_type="IMPORTS"))
    
    changes = [
        FileChange(ChangeType.RENAMED, "new.py", old_path="old.py")
    ]
    
    report = analyze_git_impact(graph, changes)
    assert len(report.mapped_entities) == 1
    assert report.mapped_entities[0].id == old_id
    
    affected = {e.id for e in report.potentially_affected_dependents}
    assert dep_id in affected


def test_git_impact_excludes_contains_parents_for_isolated_and_connected_files():
    graph = DependencyGraph()

    # Isolated modified file: has CONTAINS edges, but no external dependents
    iso_file = Entity(make_entity_id(FILE, "isolated.py"), "isolated.py", FILE, "isolated.py", 1)
    iso_cls = Entity(make_entity_id(CLASS, "isolated.py", "Box", 2), "Box", CLASS, "isolated.py", 2, parent_id=iso_file.id)
    iso_fn = Entity(make_entity_id(FUNCTION, "isolated.py", "Box.open", 3), "Box.open", FUNCTION, "isolated.py", 3, parent_id=iso_cls.id)

    for node in (iso_file, iso_cls, iso_fn):
        graph.add_node(node)
    graph.add_edge(Relationship(iso_file.id, iso_cls.id, CONTAINS))
    graph.add_edge(Relationship(iso_cls.id, iso_fn.id, CONTAINS))

    iso_report = analyze_git_impact(graph, [FileChange(ChangeType.MODIFIED, "isolated.py")])
    assert {e.id for e in iso_report.mapped_entities} == {iso_file.id, iso_cls.id, iso_fn.id}
    assert iso_report.potentially_affected_dependents == []

    # Connected caller/instantiator/importer across files
    caller_file = Entity(make_entity_id(FILE, "caller.py"), "caller.py", FILE, "caller.py", 1)
    caller_fn = Entity(make_entity_id(FUNCTION, "caller.py", "use_box", 2), "use_box", FUNCTION, "caller.py", 2, parent_id=caller_file.id)
    outer_file = Entity(make_entity_id(FILE, "outer.py"), "outer.py", FILE, "outer.py", 1)
    outer_fn = Entity(make_entity_id(FUNCTION, "outer.py", "run", 2), "run", FUNCTION, "outer.py", 2, parent_id=outer_file.id)

    for node in (caller_file, caller_fn, outer_file, outer_fn):
        graph.add_node(node)
    graph.add_edge(Relationship(caller_file.id, caller_fn.id, CONTAINS))
    graph.add_edge(Relationship(outer_file.id, outer_fn.id, CONTAINS))
    graph.add_edge(Relationship(caller_file.id, iso_file.id, IMPORTS))
    graph.add_edge(Relationship(caller_fn.id, iso_cls.id, INSTANTIATES))
    graph.add_edge(Relationship(caller_fn.id, iso_fn.id, CALLS))
    graph.add_edge(Relationship(outer_fn.id, caller_fn.id, CALLS))

    connected_report = analyze_git_impact(graph, [FileChange(ChangeType.MODIFIED, "isolated.py")])
    affected_ids = {e.id for e in connected_report.potentially_affected_dependents}
    assert affected_ids == {caller_file.id, caller_fn.id, outer_fn.id}
    assert outer_file.id not in affected_ids
