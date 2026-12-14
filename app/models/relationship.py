from dataclasses import dataclass


CONTAINS = "CONTAINS"
IMPORTS = "IMPORTS"
CALLS = "CALLS"
INSTANTIATES = "INSTANTIATES"

# Structural containment (CONTAINS) models hierarchy, not runtime/import dependency.
DEPENDENCY_RELATIONSHIP_TYPES = frozenset({IMPORTS, CALLS, INSTANTIATES})


@dataclass(frozen=True)
class Relationship:
    source_id: str
    target_id: str
    relationship_type: str
