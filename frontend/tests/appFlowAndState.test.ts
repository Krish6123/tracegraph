import assert from "node:assert/strict";
import test from "node:test";
import type { Entity, Relationship } from "../src/api.ts";
import {
  buildImpactPathMap,
  computePackageStats,
  countEntitiesByType,
  countRelationshipsByType,
  summarizeGitChanges,
} from "../src/graph.ts";
import {
  clearWorkspaceSession,
  loadWorkspaceSession,
  resolveEntitySelection,
  saveWorkspaceSession,
  SESSION_STORAGE_KEY,
} from "../src/session.ts";

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
}

test("workspace session persistence survives reload and ignores corrupt or stale data", () => {
  const storage = createMemoryStorage();
  assert.equal(loadWorkspaceSession(storage), null);

  saveWorkspaceSession(
    {
      analysisId: "analysis-123",
      repoPath: "/workspace/benchmarks/requests",
      screen: "Graph",
      selectedId: "e-1",
      graphSelectedId: "e-2",
    },
    storage,
  );

  const restored = loadWorkspaceSession(storage);
  assert.deepEqual(restored, {
    analysisId: "analysis-123",
    repoPath: "/workspace/benchmarks/requests",
    screen: "Graph",
    selectedId: "e-1",
    graphSelectedId: "e-2",
  });

  // Invalid screen falls back cleanly to Overview
  storage.setItem(
    SESSION_STORAGE_KEY,
    JSON.stringify({ analysisId: "a-2", repoPath: "/r", screen: "Graph Lab" }),
  );
  const migrated = loadWorkspaceSession(storage);
  assert.equal(migrated?.screen, "Overview");

  // Corrupt JSON does not throw
  storage.setItem(SESSION_STORAGE_KEY, "{not-valid-json");
  assert.equal(loadWorkspaceSession(storage), null);

  clearWorkspaceSession(storage);
  assert.equal(storage.getItem(SESSION_STORAGE_KEY), null);
});

test("resolveEntitySelection drops stale IDs when switching repositories", () => {
  const flaskEntities: Entity[] = [
    { id: "flask:app.py", name: "app.py", entity_type: "file", file_path: "src/flask/app.py", line_number: 1 },
  ];

  assert.equal(resolveEntitySelection("requests:adapters.py::HTTPAdapter.send", flaskEntities), "");
  assert.equal(resolveEntitySelection("flask:app.py", flaskEntities), "flask:app.py");
  assert.equal(resolveEntitySelection("", flaskEntities), "");
});

test("summarizeGitChanges accurately separates unmapped non-Python and added files from mapped baseline files", () => {
  const mappedEntities: Entity[] = [
    { id: "e1", name: "charge", entity_type: "function", file_path: "pkg/payment.py", line_number: 10 },
    { id: "e2", name: "old_fn", entity_type: "function", file_path: "pkg/legacy.py", line_number: 1 },
  ];

  const changes = [
    { change_type: "modified", path: "pkg/payment.py" },
    { change_type: "modified", path: "README.md" },
    { change_type: "added", path: "pkg/new_module.py" },
    { change_type: "renamed", path: "pkg/modern.py", old_path: "pkg/legacy.py" },
  ];

  const summary = summarizeGitChanges(changes, mappedEntities);
  assert.equal(summary.mappedFilesCount, 2);
  assert.equal(summary.unmappedFilesCount, 2);
});

test("Overview package counts and Impact path reconstruction stay consistent and exclude CONTAINS", () => {
  const entities: Entity[] = [
    { id: "f1", name: "api.py", entity_type: "file", file_path: "src/requests/api.py", line_number: 1 },
    { id: "fn1", name: "request", entity_type: "function", file_path: "src/requests/api.py", line_number: 14 },
    { id: "f2", name: "sessions.py", entity_type: "file", file_path: "src/requests/sessions.py", line_number: 1 },
    { id: "fn2", name: "Session.request", entity_type: "function", file_path: "src/requests/sessions.py", line_number: 500 },
  ];
  const relationships: Relationship[] = [
    { source_id: "f1", target_id: "fn1", relationship_type: "CONTAINS" },
    { source_id: "f2", target_id: "fn2", relationship_type: "CONTAINS" },
    { source_id: "fn1", target_id: "fn2", relationship_type: "CALLS" },
    { source_id: "fn2", target_id: "fn1", relationship_type: "CALLS" },
  ];

  const eCounts = countEntitiesByType(entities);
  assert.deepEqual(eCounts, { total: 4, file: 2, class: 0, function: 2 });

  const rCounts = countRelationshipsByType(relationships);
  assert.deepEqual(rCounts, { total: 4, CONTAINS: 2, IMPORTS: 0, CALLS: 2, INSTANTIATES: 0 });

  const pkgStats = computePackageStats(["requests"], entities);
  assert.deepEqual(pkgStats, [{ name: "requests", files: 2, classes: 0, functions: 2 }]);

  const depPaths = buildImpactPathMap("fn2", entities, relationships, "dependents");
  assert.equal(depPaths.has("f2"), false);
  assert.equal(depPaths.get("fn1")?.hops, 1);
});
