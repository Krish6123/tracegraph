import type { Entity, Relationship } from "./api";

export const DEPENDENCY_TYPES = new Set<string>(["IMPORTS", "CALLS", "INSTANTIATES"]);
export const ALL_RELATIONSHIP_TYPES = ["CONTAINS", "IMPORTS", "CALLS", "INSTANTIATES"] as const;
export type RelationshipType = (typeof ALL_RELATIONSHIP_TYPES)[number];

export type EntityBreakdown = {
  total: number;
  file: number;
  class: number;
  function: number;
};

export type RelationshipBreakdown = {
  total: number;
  CONTAINS: number;
  IMPORTS: number;
  CALLS: number;
  INSTANTIATES: number;
};

export type PackageStats = {
  name: string;
  files: number;
  classes: number;
  functions: number;
};

export type PathStep = {
  from: Entity;
  to: Entity;
  relationshipType: string;
};

export type ReconstructedPath = {
  hops: number;
  steps: PathStep[];
  cycleDetected: boolean;
};

export function countEntitiesByType(entities: Entity[]): EntityBreakdown {
  const counts: EntityBreakdown = { total: entities.length, file: 0, class: 0, function: 0 };
  for (const entity of entities) {
    if (entity.entity_type === "file") counts.file += 1;
    else if (entity.entity_type === "class") counts.class += 1;
    else if (entity.entity_type === "function") counts.function += 1;
  }
  return counts;
}

export function countRelationshipsByType(relationships: Relationship[]): RelationshipBreakdown {
  const counts: RelationshipBreakdown = {
    total: relationships.length,
    CONTAINS: 0,
    IMPORTS: 0,
    CALLS: 0,
    INSTANTIATES: 0,
  };
  for (const rel of relationships) {
    if (rel.relationship_type === "CONTAINS") counts.CONTAINS += 1;
    else if (rel.relationship_type === "IMPORTS") counts.IMPORTS += 1;
    else if (rel.relationship_type === "CALLS") counts.CALLS += 1;
    else if (rel.relationship_type === "INSTANTIATES") counts.INSTANTIATES += 1;
  }
  return counts;
}

function usesSrcLayout(entities: Entity[]): boolean {
  let hasSrcFiles = false;
  let hasSrcInit = false;
  for (const entity of entities) {
    if (entity.entity_type !== "file") continue;
    if (entity.file_path.startsWith("src/")) hasSrcFiles = true;
    if (entity.file_path === "src/__init__.py") hasSrcInit = true;
  }
  return hasSrcFiles && !hasSrcInit;
}

export function computePackageStats(packages: string[], entities: Entity[]): PackageStats[] {
  const stripSrc = usesSrcLayout(entities);
  const byPkg = new Map<string, PackageStats>();
  for (const pkg of packages) {
    byPkg.set(pkg, { name: pkg, files: 0, classes: 0, functions: 0 });
  }

  for (const entity of entities) {
    const posix = entity.file_path.replace(/\\/g, "/");
    const parts = posix.split("/");
    parts.pop(); // remove filename
    if (stripSrc && parts[0] === "src") {
      parts.shift();
    }
    const pkgName = parts.join(".");
    const row = byPkg.get(pkgName);
    if (!row) continue;
    if (entity.entity_type === "file") row.files += 1;
    else if (entity.entity_type === "class") row.classes += 1;
    else if (entity.entity_type === "function") row.functions += 1;
  }

  return packages.map((pkg) => byPkg.get(pkg)!);
}

/**
 * Reconstruct shortest dependency paths terminating at `selectedId` (direction="dependents")
 * or originating at `selectedId` (direction="dependencies") using cycle-safe BFS over
 * IMPORTS, CALLS, and INSTANTIATES only (CONTAINS is excluded).
 */
export function buildImpactPathMap(
  selectedId: string,
  entities: Entity[],
  relationships: Relationship[],
  direction: "dependents" | "dependencies",
): Map<string, ReconstructedPath> {
  const entityMap = new Map(entities.map((e) => [e.id, e]));
  const adj = new Map<string, Array<{ nextId: string; relType: string }>>();
  let cycleDetected = false;

  for (const rel of relationships) {
    if (!DEPENDENCY_TYPES.has(rel.relationship_type)) continue;
    if (direction === "dependents") {
      // Reverse walk: from target back to source (so reconstructed path goes source -> ... -> selectedId)
      const list = adj.get(rel.target_id) ?? [];
      list.push({ nextId: rel.source_id, relType: rel.relationship_type });
      adj.set(rel.target_id, list);
    } else {
      const list = adj.get(rel.source_id) ?? [];
      list.push({ nextId: rel.target_id, relType: rel.relationship_type });
      adj.set(rel.source_id, list);
    }
  }

  const visited = new Set<string>([selectedId]);
  const parent = new Map<string, { toId: string; relType: string }>();
  const queue: string[] = [selectedId];
  let head = 0;

  while (head < queue.length) {
    const current = queue[head++];
    for (const edge of adj.get(current) ?? []) {
      if (visited.has(edge.nextId)) {
        if (edge.nextId === selectedId) cycleDetected = true;
        continue;
      }
      visited.add(edge.nextId);
      parent.set(edge.nextId, { toId: current, relType: edge.relType });
      queue.push(edge.nextId);
    }
  }

  const result = new Map<string, ReconstructedPath>();
  for (const nodeId of visited) {
    if (nodeId === selectedId) continue;
    const steps: PathStep[] = [];
    let cursor = nodeId;
    const guard = new Set<string>();

    while (cursor !== selectedId && !guard.has(cursor)) {
      guard.add(cursor);
      const link = parent.get(cursor);
      if (!link) break;
      const a = entityMap.get(cursor);
      const b = entityMap.get(link.toId);
      if (!a || !b) break;
      if (direction === "dependents") {
        // Path flows: dependent -> ... -> selectedId
        steps.push({ from: a, to: b, relationshipType: link.relType });
      } else {
        // Path flows: selectedId -> ... -> dependency
        steps.push({ from: b, to: a, relationshipType: link.relType });
      }
      cursor = link.toId;
    }

    if (direction === "dependencies") {
      steps.reverse();
    }
    if (steps.length > 0) {
      result.set(nodeId, { hops: steps.length, steps, cycleDetected });
    }
  }

  return result;
}

/**
 * Multi-source BFS from mapped baseline entities to compute nearest hop distance
 * and origin mapped entity for Git potentially affected dependents.
 */
export function mapGitDependentOrigins(
  mappedEntities: Entity[],
  entities: Entity[],
  relationships: Relationship[],
): Map<string, { hops: number; mappedEntity: Entity }> {
  const entityMap = new Map(entities.map((e) => [e.id, e]));
  const reverseAdj = new Map<string, string[]>();

  for (const rel of relationships) {
    if (!DEPENDENCY_TYPES.has(rel.relationship_type)) continue;
    const list = reverseAdj.get(rel.target_id) ?? [];
    list.push(rel.source_id);
    reverseAdj.set(rel.target_id, list);
  }

  const visited = new Set<string>();
  const origin = new Map<string, { hops: number; mappedEntity: Entity }>();
  const queue: Array<{ id: string; hops: number; mapped: Entity }> = [];

  for (const m of mappedEntities) {
    visited.add(m.id);
    queue.push({ id: m.id, hops: 0, mapped: m });
  }

  let head = 0;
  while (head < queue.length) {
    const current = queue[head++];
    for (const prevId of reverseAdj.get(current.id) ?? []) {
      if (visited.has(prevId)) continue;
      visited.add(prevId);
      const nextHops = current.hops + 1;
      origin.set(prevId, { hops: nextHops, mappedEntity: current.mapped });
      queue.push({ id: prevId, hops: nextHops, mapped: current.mapped });
    }
  }

  // Keep only nodes present in entityMap
  for (const id of Array.from(origin.keys())) {
    if (!entityMap.has(id)) origin.delete(id);
  }
  return origin;
}

/**
 * Detect directed cycle back-edges among a set of visible edges using 3-color DFS.
 */
export function detectCycleEdges(nodeIds: string[], edges: Relationship[]): Set<string> {
  const adj = new Map<string, Relationship[]>();
  for (const edge of edges) {
    const list = adj.get(edge.source_id) ?? [];
    list.push(edge);
    adj.set(edge.source_id, list);
  }

  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const backEdgeKeys = new Set<string>();

  function dfs(u: string) {
    state.set(u, 1);
    for (const edge of adj.get(u) ?? []) {
      const vState = state.get(edge.target_id) ?? 0;
      if (vState === 1) {
        backEdgeKeys.add(`${edge.source_id}|${edge.target_id}|${edge.relationship_type}`);
      } else if (vState === 0) {
        dfs(edge.target_id);
      }
    }
    state.set(u, 2);
  }

  for (const id of nodeIds) {
    if ((state.get(id) ?? 0) === 0) dfs(id);
  }
  return backEdgeKeys;
}

export function edgeKey(rel: Relationship): string {
  return `${rel.source_id}|${rel.target_id}|${rel.relationship_type}`;
}

export function repoDisplayName(repositoryPath: string): string {
  const parts = repositoryPath.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] || repositoryPath;
}

export type GitChangeSummaryCounts = {
  mappedFilesCount: number;
  unmappedFilesCount: number;
};

/**
 * Count changed files that actually map to one or more baseline entities
 * versus unmapped files (such as newly added files or non-Python edits).
 */
export function summarizeGitChanges(
  changes: Array<{ change_type: string; path: string; old_path?: string | null }>,
  mappedEntities: Entity[],
): GitChangeSummaryCounts {
  const mappedPaths = new Set(mappedEntities.map((e) => e.file_path));
  let mappedFilesCount = 0;

  for (const change of changes) {
    if (change.change_type === "added") continue;
    const lookupPath =
      change.change_type === "renamed" && change.old_path ? change.old_path : change.path;
    if (mappedPaths.has(lookupPath)) {
      mappedFilesCount += 1;
    }
  }

  return {
    mappedFilesCount,
    unmappedFilesCount: Math.max(0, changes.length - mappedFilesCount),
  };
}
