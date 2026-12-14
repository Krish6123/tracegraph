import assert from "node:assert/strict";
import test from "node:test";
import type { Entity, Relationship } from "../src/api.ts";
import type { RelationshipType } from "../src/graph.ts";
import {
  collapseBranch,
  countCollapsibleNodes,
  countEntityRelationshipsByType,
  countHiddenNeighbors,
  createExplorationState,
  DEFAULT_EXPAND_LIMIT,
  expandBranch,
  filterAndGroupEntities,
  findDirectedPath,
  getVisibleNodeIds,
  pickDefaultRootEntity,
  pickSuggestedRootEntities,
  pinNodes,
  reconcileStateForActiveTypes,
  searchEntities,
  togglePinnedNode,
} from "../src/components/graphPrototypeHelpers.ts";

function makeEntity(id: string, type = "function", file = "pkg/mod.py", line = 1): Entity {
  return {
    id,
    name: id,
    entity_type: type,
    file_path: file,
    line_number: line,
  };
}

function makeRel(source_id: string, target_id: string, relationship_type: RelationshipType): Relationship {
  return { source_id, target_id, relationship_type };
}

const DEP_TYPES = new Set<RelationshipType>(["IMPORTS", "CALLS", "INSTANTIATES"]);
const ALL_TYPES = new Set<RelationshipType>(["CONTAINS", "IMPORTS", "CALLS", "INSTANTIATES"]);

test("progressive expansion respects cap, avoids duplicates, and allows incremental follow-up", () => {
  const rels: Relationship[] = [makeRel("R", "HUB", "CALLS")];
  for (let i = 0; i < 24; i += 1) {
    rels.push(makeRel("HUB", `N${String(i).padStart(2, "0")}`, "CALLS"));
  }

  let state = createExplorationState("R", rels, DEP_TYPES, 1, 10);
  assert.deepEqual(Array.from(getVisibleNodeIds(state)).sort(), ["HUB", "R"]);
  assert.equal(countHiddenNeighbors("HUB", getVisibleNodeIds(state), rels, DEP_TYPES), 24);

  // First expand should add at most DEFAULT_EXPAND_LIMIT (15) nodes
  const first = expandBranch("HUB", state, rels, DEP_TYPES);
  assert.equal(first.addedIds.length, DEFAULT_EXPAND_LIMIT);
  assert.equal(first.remainingHidden, 9);
  state = first.state;
  assert.equal(getVisibleNodeIds(state).size, 2 + DEFAULT_EXPAND_LIMIT);
  assert.equal(countHiddenNeighbors("HUB", getVisibleNodeIds(state), rels, DEP_TYPES), 9);

  // Second expand adds remaining 9 without duplicates
  const second = expandBranch("HUB", state, rels, DEP_TYPES);
  assert.equal(second.addedIds.length, 9);
  assert.equal(second.remainingHidden, 0);
  state = second.state;
  assert.equal(getVisibleNodeIds(state).size, 26);

  // Third expand adds nothing
  const third = expandBranch("HUB", state, rels, DEP_TYPES);
  assert.equal(third.addedIds.length, 0);
  assert.equal(getVisibleNodeIds(third.state).size, 26);
});

test("collapse branch on simple tree removes transitive descendants but keeps root and anchor", () => {
  // Seed: R -> A; then expand A -> B, expand B -> C
  const rels: Relationship[] = [
    makeRel("R", "A", "CALLS"),
    makeRel("A", "B", "CALLS"),
    makeRel("B", "C", "CALLS"),
  ];

  let state = createExplorationState("R", rels, DEP_TYPES, 1);
  assert.deepEqual(Array.from(getVisibleNodeIds(state)).sort(), ["A", "R"]);

  state = expandBranch("A", state, rels, DEP_TYPES).state;
  state = expandBranch("B", state, rels, DEP_TYPES).state;
  assert.deepEqual(Array.from(getVisibleNodeIds(state)).sort(), ["A", "B", "C", "R"]);
  assert.equal(countCollapsibleNodes("A", state), 2);

  const collapsed = collapseBranch("A", state);
  assert.deepEqual(Array.from(getVisibleNodeIds(collapsed)).sort(), ["A", "R"]);
  assert.equal(countCollapsibleNodes("A", collapsed), 0);
});

test("collapse branch preserves shared dependencies owned by another expanded branch", () => {
  // R -> A, R -> B; A -> S, A -> A_ONLY; B -> S, B -> B_ONLY
  const rels: Relationship[] = [
    makeRel("R", "A", "CALLS"),
    makeRel("R", "B", "CALLS"),
    makeRel("A", "S", "CALLS"),
    makeRel("A", "A_ONLY", "CALLS"),
    makeRel("B", "S", "CALLS"),
    makeRel("B", "B_ONLY", "CALLS"),
  ];

  let state = createExplorationState("R", rels, DEP_TYPES, 1);
  state = expandBranch("A", state, rels, DEP_TYPES).state;
  state = expandBranch("B", state, rels, DEP_TYPES).state;
  assert.deepEqual(
    Array.from(getVisibleNodeIds(state)).sort(),
    ["A", "A_ONLY", "B", "B_ONLY", "R", "S"],
  );

  // Collapse A: A_ONLY disappears, S stays because B also owns S
  const afterCollapseA = collapseBranch("A", state);
  assert.deepEqual(
    Array.from(getVisibleNodeIds(afterCollapseA)).sort(),
    ["A", "B", "B_ONLY", "R", "S"],
  );

  // Collapse B: now S and B_ONLY disappear
  const afterCollapseB = collapseBranch("B", afterCollapseA);
  assert.deepEqual(Array.from(getVisibleNodeIds(afterCollapseB)).sort(), ["A", "B", "R"]);
});

test("collapse branch handles directed cycles safely without infinite loops", () => {
  // Cycle 1: A <-> C? No, R -> A -> B -> C -> D -> B, plus C -> X
  // A does NOT directly touch C, D, or X; B -> C -> D -> B forms a directed cycle.
  const rels: Relationship[] = [
    makeRel("R", "A", "CALLS"),
    makeRel("A", "B", "CALLS"),
    makeRel("B", "C", "CALLS"),
    makeRel("C", "D", "CALLS"),
    makeRel("D", "B", "CALLS"),
    makeRel("C", "X", "CALLS"),
  ];

  let state = createExplorationState("R", rels, DEP_TYPES, 1);
  state = expandBranch("A", state, rels, DEP_TYPES).state;
  state = expandBranch("B", state, rels, DEP_TYPES).state;
  state = expandBranch("C", state, rels, DEP_TYPES).state;
  state = expandBranch("D", state, rels, DEP_TYPES).state;
  assert.deepEqual(Array.from(getVisibleNodeIds(state)).sort(), ["A", "B", "C", "D", "R", "X"]);

  // Collapsing C removes X (leaving cycle nodes anchored via B)
  const afterC = collapseBranch("C", state);
  assert.deepEqual(Array.from(getVisibleNodeIds(afterC)).sort(), ["A", "B", "C", "D", "R"]);

  // Collapsing B removes C, D, and X cleanly even with D -> B cycle
  const afterB = collapseBranch("B", state);
  assert.deepEqual(Array.from(getVisibleNodeIds(afterB)).sort(), ["A", "B", "R"]);

  // Cycle 2: A -> B -> C -> A where A directly owns C via incoming edge C -> A, plus B -> D
  const directBackRels: Relationship[] = [
    makeRel("R", "A", "CALLS"),
    makeRel("A", "B", "CALLS"),
    makeRel("B", "C", "CALLS"),
    makeRel("C", "A", "CALLS"),
    makeRel("B", "D", "CALLS"),
  ];
  let s2 = createExplorationState("R", directBackRels, DEP_TYPES, 1);
  s2 = expandBranch("A", s2, directBackRels, DEP_TYPES).state;
  s2 = expandBranch("B", s2, directBackRels, DEP_TYPES).state;
  // Expanding A introduced both B and C; collapsing B drops D while preserving C (owned by A)
  const s2AfterB = collapseBranch("B", s2);
  assert.deepEqual(Array.from(getVisibleNodeIds(s2AfterB)).sort(), ["A", "B", "C", "R"]);
  // Collapsing A removes B, C, and D cleanly
  const s2AfterA = collapseBranch("A", s2);
  assert.deepEqual(Array.from(getVisibleNodeIds(s2AfterA)).sort(), ["A", "R"]);
});

test("collapse branch on one expanded branch leaves sibling expanded branches untouched", () => {
  const rels: Relationship[] = [
    makeRel("R", "A", "CALLS"),
    makeRel("R", "B", "CALLS"),
    makeRel("A", "A1", "IMPORTS"),
    makeRel("B", "B1", "CALLS"),
    makeRel("B1", "B2", "INSTANTIATES"),
  ];

  let state = createExplorationState("R", rels, DEP_TYPES, 1);
  state = expandBranch("A", state, rels, DEP_TYPES).state;
  state = expandBranch("B", state, rels, DEP_TYPES).state;
  state = expandBranch("B1", state, rels, DEP_TYPES).state;

  const afterA = collapseBranch("A", state);
  assert.deepEqual(
    Array.from(getVisibleNodeIds(afterA)).sort(),
    ["A", "B", "B1", "B2", "R"],
  );
});

test("collapse of the root never removes root or unexpectedly erases the graph", () => {
  const rels: Relationship[] = [
    makeRel("R", "A", "CALLS"),
    makeRel("R", "B", "CALLS"),
    makeRel("A", "A1", "CALLS"),
  ];

  let state = createExplorationState("R", rels, DEP_TYPES, 1);
  // Collapsing root directly right after initialization leaves initial graph intact
  assert.equal(countCollapsibleNodes("R", state), 0);
  const afterInitialRootCollapse = collapseBranch("R", state);
  assert.deepEqual(Array.from(getVisibleNodeIds(afterInitialRootCollapse)).sort(), ["A", "B", "R"]);

  // Even when expanding another child branch and collapsing root, seed + root stay
  state = expandBranch("A", state, rels, DEP_TYPES).state;
  const afterRootCollapse = collapseBranch("R", state);
  assert.ok(getVisibleNodeIds(afterRootCollapse).has("R"));
  assert.ok(getVisibleNodeIds(afterRootCollapse).has("A"));
  assert.ok(getVisibleNodeIds(afterRootCollapse).has("B"));
});

test("independently pinned nodes survive branch collapse and relationship filter pruning", () => {
  const rels: Relationship[] = [
    makeRel("R", "A", "CALLS"),
    makeRel("A", "P", "CONTAINS"),
    makeRel("A", "Q", "CALLS"),
  ];

  let state = createExplorationState("R", rels, ALL_TYPES, 1);
  state = expandBranch("A", state, rels, ALL_TYPES).state;
  state = togglePinnedNode("P", state, true);

  // Collapsing A removes Q, preserves pinned P
  const afterCollapse = collapseBranch("A", state);
  assert.deepEqual(Array.from(getVisibleNodeIds(afterCollapse)).sort(), ["A", "P", "R"]);

  // Filtering out CONTAINS on un-collapsed state keeps pinned P, removes nothing still connected via CALLS
  const filtered = reconcileStateForActiveTypes(state, rels, DEP_TYPES, false);
  assert.ok(getVisibleNodeIds(filtered).has("P"));
  assert.ok(getVisibleNodeIds(filtered).has("Q"));
});

test("relationship filtering prunes isolated CONTAINS-only nodes and leaves zero orphans", () => {
  const rels: Relationship[] = [
    makeRel("FILE_R", "FN_A", "CONTAINS"),
    makeRel("FILE_R", "FN_B", "CONTAINS"),
    makeRel("FN_A", "FN_EXT", "CALLS"),
    makeRel("FILE_R", "FILE_OTHER", "IMPORTS"),
  ];

  // Start with all types including CONTAINS around FILE_R
  let state = createExplorationState("FILE_R", rels, ALL_TYPES, 2);
  assert.deepEqual(
    Array.from(getVisibleNodeIds(state)).sort(),
    ["FILE_OTHER", "FILE_R", "FN_A", "FN_B", "FN_EXT"],
  );

  // Disabling CONTAINS disconnects FN_A, FN_B, and FN_EXT from FILE_R -> all 3 must be pruned
  const depOnlyState = reconcileStateForActiveTypes(state, rels, DEP_TYPES, false);
  assert.deepEqual(
    Array.from(getVisibleNodeIds(depOnlyState)).sort(),
    ["FILE_OTHER", "FILE_R"],
  );

  // Re-enabling CONTAINS brings back connected CONTAINS nodes cleanly
  const reEnabled = reconcileStateForActiveTypes(depOnlyState, rels, ALL_TYPES, true);
  assert.deepEqual(
    Array.from(getVisibleNodeIds(reEnabled)).sort(),
    ["FILE_OTHER", "FILE_R", "FN_A", "FN_B"],
  );
});

test("findDirectedPath follows directed active edges cleanly and respects filters", () => {
  const rels: Relationship[] = [
    makeRel("A", "B", "CALLS"),
    makeRel("B", "C", "INSTANTIATES"),
    makeRel("C", "A", "IMPORTS"),
    makeRel("C", "D", "CONTAINS"),
  ];

  const path = findDirectedPath("A", "C", rels, DEP_TYPES);
  assert.equal(path.found, true);
  assert.deepEqual(path.nodeIds, ["A", "B", "C"]);
  assert.equal(path.steps.length, 2);

  // Cannot traverse CONTAINS edge when CONTAINS is filtered off
  const blocked = findDirectedPath("A", "D", rels, DEP_TYPES);
  assert.equal(blocked.found, false);

  // Pinning path nodes brings them in cleanly without duplicates
  const state = createExplorationState("A", rels, DEP_TYPES, 1);
  const pinned = pinNodes(path.nodeIds, state);
  assert.deepEqual(Array.from(getVisibleNodeIds(pinned)).sort(), ["A", "B", "C"]);
});

test("set root resets previous branches cleanly and pickDefaultRootEntity prefers connected functions", () => {
  const entities = [
    makeEntity("FILE_1", "file", "a.py", 1),
    makeEntity("FN_HUB", "function", "a.py", 10),
  ];
  const rels: Relationship[] = [
    makeRel("FILE_1", "FN_HUB", "CONTAINS"),
    makeRel("CALLER", "FN_HUB", "CALLS"),
    makeRel("FN_HUB", "CALLEE", "CALLS"),
  ];

  const picked = pickDefaultRootEntity(entities, rels);
  assert.equal(picked?.id, "FN_HUB");

  let oldState = createExplorationState("FN_HUB", rels, DEP_TYPES, 1);
  oldState = expandBranch("CALLEE", oldState, [
    ...rels,
    makeRel("CALLEE", "DEEP", "CALLS"),
  ], DEP_TYPES).state;
  assert.ok(getVisibleNodeIds(oldState).has("DEEP"));

  // Switching root recomputes clean initial state with zero stale branches or pins
  const resetState = createExplorationState("FILE_1", rels, ALL_TYPES, 1);
  assert.equal(resetState.rootId, "FILE_1");
  assert.equal(resetState.branchOwners.size, 0);
  assert.equal(resetState.pinnedNodeIds.size, 0);
  assert.deepEqual(Array.from(getVisibleNodeIds(resetState)).sort(), ["FILE_1", "FN_HUB"]);
});

test("searchEntities searches all repository entities and surfaces HTTPAdapter.send above noise", () => {
  const entities: Entity[] = [];
  // Add 25 unrelated entities matching "send" earlier in file order
  for (let i = 0; i < 25; i += 1) {
    entities.push(makeEntity(`send_helper_${i}`, "function", `requests/a_noise_${i}.py`, i + 1));
  }
  const target = makeEntity("HTTPAdapter.send", "function", "requests/adapters.py", 432);
  entities.push(target, makeEntity("Session.send", "function", "requests/sessions.py", 650));

  // Search exact qualified method name regardless of active visible subgraph
  const exact = searchEntities(entities, "HTTPAdapter.send", 20);
  assert.equal(exact.length, 1);
  assert.equal(exact[0].id, "HTTPAdapter.send");

  // Multi-token path + method search works cleanly
  const multi = searchEntities(entities, "adapters send", 20);
  assert.equal(multi[0].id, "HTTPAdapter.send");

  // Starting from empty selection picks a connected default, then jumping to HTTPAdapter.send roots its neighborhood
  const rels: Relationship[] = [
    makeRel("Session.send", "HTTPAdapter.send", "CALLS"),
    makeRel("HTTPAdapter.send", "HTTPAdapter.get_connection", "CALLS"),
  ];
  const initialRoot = pickDefaultRootEntity(entities, rels);
  assert.ok(initialRoot !== null);

  const jumped = createExplorationState(exact[0].id, rels, DEP_TYPES, 1);
  assert.equal(jumped.rootId, "HTTPAdapter.send");
  assert.deepEqual(
    Array.from(getVisibleNodeIds(jumped)).sort(),
    ["HTTPAdapter.get_connection", "HTTPAdapter.send", "Session.send"],
  );
});

test("filterAndGroupEntities supports browsing empty query and filtering by FILE, CLASS, FUNCTION", () => {
  const entities: Entity[] = [
    makeEntity("sessions.py", "file", "requests/sessions.py", 1),
    makeEntity("Session", "class", "requests/sessions.py", 350),
    makeEntity("Session.send", "function", "requests/sessions.py", 650),
    makeEntity("HTTPAdapter", "class", "requests/adapters.py", 80),
    makeEntity("HTTPAdapter.send", "function", "requests/adapters.py", 432),
  ];

  // Empty query returns full sorted list grouped cleanly by kind
  const allGrouped = filterAndGroupEntities(entities, "", "all");
  assert.equal(allGrouped.totalMatches, 5);
  assert.equal(allGrouped.files.length, 1);
  assert.equal(allGrouped.classes.length, 2);
  assert.equal(allGrouped.functions.length, 2);
  assert.equal(allGrouped.quickJump.length, 0);

  // Kind filter isolates classes
  const onlyClasses = filterAndGroupEntities(entities, "", "class");
  assert.equal(onlyClasses.totalMatches, 2);
  assert.equal(onlyClasses.files.length, 0);
  assert.equal(onlyClasses.functions.length, 0);

  // Query filters across path + line number too
  const lineFiltered = filterAndGroupEntities(entities, "adapters L432", "all");
  assert.equal(lineFiltered.totalMatches, 1);
  assert.equal(lineFiltered.functions[0].id, "HTTPAdapter.send");
});

test("1-hop vs 2-hop neighbourhoods and empty/isolated states behave cleanly", () => {
  const entities = [
    makeEntity("R", "function", "pkg/core.py", 10),
    makeEntity("N1", "function", "pkg/core.py", 20),
    makeEntity("N2", "function", "pkg/core.py", 30),
    makeEntity("FILE_ONLY", "file", "pkg/isolated.py", 1),
    makeEntity("LONELY_FN", "function", "pkg/isolated.py", 5),
  ];
  const rels: Relationship[] = [
    makeRel("R", "N1", "CALLS"),
    makeRel("N1", "N2", "CALLS"),
    makeRel("FILE_ONLY", "LONELY_FN", "CONTAINS"),
  ];

  // Unselected state is empty until user selects an entity
  const emptyState = createExplorationState(null, rels, ALL_TYPES, 1);
  assert.equal(emptyState.rootId, null);
  assert.equal(getVisibleNodeIds(emptyState).size, 0);

  // Suggested roots prefer connected dependency hubs over CONTAINS-only nodes
  const suggestions = pickSuggestedRootEntities(entities, rels, 2);
  assert.ok(suggestions.some((e) => e.id === "N1" || e.id === "R"));

  // 1-hop vs 2-hop neighborhood
  const hop1 = createExplorationState("R", rels, DEP_TYPES, 1);
  assert.deepEqual(Array.from(getVisibleNodeIds(hop1)).sort(), ["N1", "R"]);
  const hop2 = createExplorationState("R", rels, DEP_TYPES, 2);
  assert.deepEqual(Array.from(getVisibleNodeIds(hop2)).sort(), ["N1", "N2", "R"]);

  // Isolated under DEP_TYPES exposes exact hidden CONTAINS count cleanly
  const counts = countEntityRelationshipsByType("LONELY_FN", rels);
  assert.equal(counts.CONTAINS, 1);
  assert.equal(counts.CALLS, 0);

  // Repo switch without stale selection
  const repo2State = createExplorationState(null, [], ALL_TYPES, 1);
  assert.equal(repo2State.rootId, null);
  assert.equal(getVisibleNodeIds(repo2State).size, 0);
});
