import type { Entity, Relationship } from "../api";
import { edgeKey, type RelationshipType } from "../graph";

export const DEFAULT_INITIAL_MAX_NODES = 48;
export const DEFAULT_EXPAND_LIMIT = 15;

export type PathResult = {
  found: boolean;
  nodeIds: string[];
  edgeKeys: Set<string>;
  steps: Array<{
    fromId: string;
    toId: string;
    relationshipType: string;
  }>;
};

export type GraphExplorationState = {
  rootId: string | null;
  seedNodeIds: Set<string>;
  branchOwners: Map<string, Set<string>>;
  pinnedNodeIds: Set<string>;
};

export type ExpansionResult = {
  state: GraphExplorationState;
  addedIds: string[];
  remainingHidden: number;
};

/**
 * Pick an informative default starting entity for neighborhood exploration:
 * prefers an entity with both incoming and outgoing non-CONTAINS dependency edges.
 */
export function pickDefaultRootEntity(
  entities: Entity[],
  relationships: Relationship[],
): Entity | null {
  if (entities.length === 0) return null;

  const inDegree = new Map<string, number>();
  const outDegree = new Map<string, number>();

  for (const rel of relationships) {
    if (rel.relationship_type === "CONTAINS") continue;
    outDegree.set(rel.source_id, (outDegree.get(rel.source_id) ?? 0) + 1);
    inDegree.set(rel.target_id, (inDegree.get(rel.target_id) ?? 0) + 1);
  }

  let best: Entity | null = null;
  let bestScore = -1;

  for (const entity of entities) {
    const inC = inDegree.get(entity.id) ?? 0;
    const outC = outDegree.get(entity.id) ?? 0;
    const total = inC + outC;
    if (total === 0) continue;
    const balanceBonus = inC > 0 && outC > 0 ? 10 : 0;
    const normType = entity.entity_type.toLowerCase();
    const typeBonus = normType === "function" ? 2 : normType === "class" ? 1 : 0;
    const score = balanceBonus + typeBonus + Math.min(total, 16);
    if (score > bestScore) {
      bestScore = score;
      best = entity;
    }
  }

  return best ?? entities[0];
}

/**
 * Search across all repository entities by entity name, file path, or type.
 * Supports multi-token queries (e.g. "adapters send") and prioritizes exact and prefix matches
 * so qualified method names like "HTTPAdapter.send" surface reliably in large repositories.
 */
export function searchEntities(
  entities: Entity[],
  query: string,
  limit = 20,
): Entity[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return [];

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const scored: Array<{ entity: Entity; rank: number }> = [];

  for (const entity of entities) {
    const nameLower = entity.name.toLowerCase();
    const pathLower = entity.file_path.toLowerCase();
    const combined = `${nameLower} ${pathLower} ${entity.entity_type.toLowerCase()}`;

    const matchesAll = tokens.every((tok) => combined.includes(tok));
    if (!matchesAll) continue;

    let rank = 4;
    if (nameLower === trimmed) {
      rank = 0;
    } else if (nameLower.startsWith(trimmed)) {
      rank = 1;
    } else if (nameLower.includes(trimmed) || nameLower.endsWith(`.${trimmed}`)) {
      rank = 2;
    } else if (pathLower.includes(trimmed)) {
      rank = 3;
    }

    scored.push({ entity, rank });
  }

  scored.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.entity.name.length - b.entity.name.length ||
      a.entity.file_path.localeCompare(b.entity.file_path) ||
      a.entity.line_number - b.entity.line_number,
  );

  return scored.slice(0, limit).map((item) => item.entity);
}

export type EntityTypeFilter = "all" | "file" | "class" | "function";

export type GroupedEntityFilterResult = {
  totalMatches: number;
  files: Entity[];
  classes: Entity[];
  functions: Entity[];
  quickJump: Entity[];
};

/**
 * Filter, sort, and group the full repository entity list by FILE, CLASS, and FUNCTION.
 * Works with an empty query so users can browse the entire repository cleanly.
 */
export function filterAndGroupEntities(
  entities: Entity[],
  query: string,
  typeFilter: EntityTypeFilter = "all",
  quickJumpLimit = 16,
): GroupedEntityFilterResult {
  const trimmed = query.trim().toLowerCase();
  const tokens = trimmed ? trimmed.split(/\s+/).filter(Boolean) : [];

  const matched = entities.filter((entity) => {
    const normType = entity.entity_type.toLowerCase();
    if (typeFilter !== "all" && normType !== typeFilter) return false;
    if (tokens.length === 0) return true;
    const combined = `${entity.name} ${entity.file_path} ${normType} l${entity.line_number}`.toLowerCase();
    return tokens.every((tok) => combined.includes(tok));
  });

  const sorted = [...matched].sort(
    (a, b) =>
      a.file_path.localeCompare(b.file_path) ||
      a.line_number - b.line_number ||
      a.name.localeCompare(b.name),
  );

  const files: Entity[] = [];
  const classes: Entity[] = [];
  const functions: Entity[] = [];
  for (const entity of sorted) {
    const t = entity.entity_type.toLowerCase();
    if (t === "file") files.push(entity);
    else if (t === "class") classes.push(entity);
    else functions.push(entity);
  }

  const quickJump = trimmed ? searchEntities(sorted, query, quickJumpLimit) : [];

  return {
    totalMatches: sorted.length,
    files,
    classes,
    functions,
    quickJump,
  };
}

/**
 * Suggest top well-connected entities for empty-state quick start without selecting
 * an arbitrary isolated entity silently.
 */
export function pickSuggestedRootEntities(
  entities: Entity[],
  relationships: Relationship[],
  limit = 6,
): Entity[] {
  const entityMap = new Map(entities.map((e) => [e.id, e]));
  const depDegree = new Map<string, number>();
  const allDegree = new Map<string, number>();

  for (const rel of relationships) {
    allDegree.set(rel.source_id, (allDegree.get(rel.source_id) ?? 0) + 1);
    allDegree.set(rel.target_id, (allDegree.get(rel.target_id) ?? 0) + 1);
    if (rel.relationship_type !== "CONTAINS") {
      depDegree.set(rel.source_id, (depDegree.get(rel.source_id) ?? 0) + 1);
      depDegree.set(rel.target_id, (depDegree.get(rel.target_id) ?? 0) + 1);
    }
  }

  const scored: Array<{ entity: Entity; score: number }> = [];
  for (const entity of entities) {
    const dep = depDegree.get(entity.id) ?? 0;
    const total = allDegree.get(entity.id) ?? 0;
    if (total === 0) continue;
    const t = entity.entity_type.toLowerCase();
    const typeBonus = t === "function" ? 3 : t === "class" ? 2 : 0;
    scored.push({ entity, score: dep * 3 + total + typeBonus });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.entity.file_path.localeCompare(b.entity.file_path) ||
      a.entity.line_number - b.entity.line_number,
  );

  const picked = scored.slice(0, limit).map((s) => s.entity);
  if (picked.length > 0) return picked;
  return entities.slice(0, limit).filter((e) => entityMap.has(e.id));
}

/**
 * Summarize relationship counts touching `entityId` grouped by relationship type.
 */
export function countEntityRelationshipsByType(
  entityId: string,
  relationships: Relationship[],
): Record<RelationshipType, number> {
  const counts: Record<RelationshipType, number> = {
    CONTAINS: 0,
    IMPORTS: 0,
    CALLS: 0,
    INSTANTIATES: 0,
  };
  for (const rel of relationships) {
    if (rel.source_id !== entityId && rel.target_id !== entityId) continue;
    const t = rel.relationship_type as RelationshipType;
    if (t in counts) {
      counts[t] += 1;
    }
  }
  return counts;
}

/**
 * Compute initial neighborhood node IDs around a root entity across the allowed relationship types.
 * Caps expansion cleanly so initial layout stays fast and readable.
 */
export function buildInitialNeighborhood(
  rootId: string,
  relationships: Relationship[],
  activeTypes: Set<RelationshipType>,
  hops = 1,
  maxNodes = DEFAULT_INITIAL_MAX_NODES,
): Set<string> {
  const visible = new Set<string>([rootId]);
  let frontier = [rootId];

  for (let depth = 0; depth < hops && frontier.length > 0 && visible.size < maxNodes; depth += 1) {
    const nextFrontier: string[] = [];
    for (const nodeId of frontier) {
      for (const rel of relationships) {
        if (!activeTypes.has(rel.relationship_type as RelationshipType)) continue;
        let neighbor: string | null = null;
        if (rel.source_id === nodeId) neighbor = rel.target_id;
        else if (rel.target_id === nodeId) neighbor = rel.source_id;

        if (neighbor && !visible.has(neighbor)) {
          visible.add(neighbor);
          nextFrontier.push(neighbor);
          if (visible.size >= maxNodes) break;
        }
      }
      if (visible.size >= maxNodes) break;
    }
    frontier = nextFrontier;
  }

  return visible;
}

/**
 * Create a clean initial exploration state centered on `rootId`.
 */
export function createExplorationState(
  rootId: string | null,
  relationships: Relationship[],
  activeTypes: Set<RelationshipType>,
  hops = 1,
  maxNodes = DEFAULT_INITIAL_MAX_NODES,
): GraphExplorationState {
  if (!rootId) {
    return {
      rootId: null,
      seedNodeIds: new Set(),
      branchOwners: new Map(),
      pinnedNodeIds: new Set(),
    };
  }

  const seedNodeIds = buildInitialNeighborhood(
    rootId,
    relationships,
    activeTypes,
    hops,
    maxNodes,
  );
  return {
    rootId,
    seedNodeIds,
    branchOwners: new Map(),
    pinnedNodeIds: new Set(),
  };
}

/**
 * Compute the deduplicated set of all visible node IDs from exploration state.
 */
export function getVisibleNodeIds(state: GraphExplorationState): Set<string> {
  const visible = new Set<string>();
  if (state.rootId) visible.add(state.rootId);
  for (const id of state.seedNodeIds) visible.add(id);
  for (const owned of state.branchOwners.values()) {
    for (const id of owned) visible.add(id);
  }
  for (const id of state.pinnedNodeIds) visible.add(id);
  return visible;
}

/**
 * Return 1-hop neighbors of `nodeId` along `activeTypes`, sorted deterministically.
 */
export function getDirectNeighborIds(
  nodeId: string,
  relationships: Relationship[],
  activeTypes: Set<RelationshipType>,
): string[] {
  const neighbors = new Set<string>();
  for (const rel of relationships) {
    if (!activeTypes.has(rel.relationship_type as RelationshipType)) continue;
    if (rel.source_id === nodeId && rel.target_id !== nodeId) {
      neighbors.add(rel.target_id);
    } else if (rel.target_id === nodeId && rel.source_id !== nodeId) {
      neighbors.add(rel.source_id);
    }
  }
  return Array.from(neighbors).sort();
}

/**
 * Count how many direct neighbors of `nodeId` (along active types) are currently hidden.
 */
export function countHiddenNeighbors(
  nodeId: string,
  visibleIds: Set<string>,
  relationships: Relationship[],
  activeTypes: Set<RelationshipType>,
): number {
  let hidden = 0;
  const seen = new Set<string>();
  for (const rel of relationships) {
    if (!activeTypes.has(rel.relationship_type as RelationshipType)) continue;
    let neighbor: string | null = null;
    if (rel.source_id === nodeId) neighbor = rel.target_id;
    else if (rel.target_id === nodeId) neighbor = rel.source_id;
    if (neighbor && neighbor !== nodeId && !visibleIds.has(neighbor) && !seen.has(neighbor)) {
      seen.add(neighbor);
      hidden += 1;
    }
  }
  return hidden;
}

/**
 * Clone exploration state so React updates remain pure and immutable.
 */
function cloneState(state: GraphExplorationState): GraphExplorationState {
  const branchOwners = new Map<string, Set<string>>();
  for (const [owner, owned] of state.branchOwners.entries()) {
    branchOwners.set(owner, new Set(owned));
  }
  return {
    rootId: state.rootId,
    seedNodeIds: new Set(state.seedNodeIds),
    branchOwners,
    pinnedNodeIds: new Set(state.pinnedNodeIds),
  };
}

/**
 * Incrementally expand `anchorId` up to `limit` previously hidden direct neighbors.
 * Tracks ownership under `anchorId` (including co-ownership of shared non-seed branch neighbors)
 * so collapsing another branch never drops shared dependencies owned by `anchorId`.
 */
export function expandBranch(
  anchorId: string,
  state: GraphExplorationState,
  relationships: Relationship[],
  activeTypes: Set<RelationshipType>,
  limit = DEFAULT_EXPAND_LIMIT,
): ExpansionResult {
  const currentVisible = getVisibleNodeIds(state);
  const directNeighbors = getDirectNeighborIds(anchorId, relationships, activeTypes);

  const hiddenNeighbors = directNeighbors.filter((id) => !currentVisible.has(id));
  const batch = hiddenNeighbors.slice(0, Math.max(0, limit));
  const remainingHidden = Math.max(0, hiddenNeighbors.length - batch.length);

  if (!currentVisible.has(anchorId) && state.rootId !== anchorId) {
    // Anchor must be present on canvas to own an expanded branch cleanly.
    const nextState = cloneState(state);
    nextState.pinnedNodeIds.add(anchorId);
    const owned = nextState.branchOwners.get(anchorId) ?? new Set<string>();
    for (const id of batch) owned.add(id);
    if (owned.size > 0) nextState.branchOwners.set(anchorId, owned);
    return { state: nextState, addedIds: batch, remainingHidden };
  }

  const nextState = cloneState(state);
  const owned = nextState.branchOwners.get(anchorId) ?? new Set<string>();

  // Record co-ownership for visible non-seed branch neighbors already connected to anchorId
  // so expanding a shared dependency protects it if the original introducer collapses.
  for (const id of directNeighbors) {
    if (currentVisible.has(id) && !nextState.seedNodeIds.has(id) && id !== nextState.rootId) {
      owned.add(id);
    }
  }

  for (const id of batch) {
    owned.add(id);
  }

  if (owned.size > 0) {
    nextState.branchOwners.set(anchorId, owned);
  }

  return {
    state: nextState,
    addedIds: batch,
    remainingHidden,
  };
}

/**
 * Compute surviving node IDs and surviving branchOwners via directed fixed-point propagation
 * starting from root, initial seed nodes, and explicitly pinned nodes.
 * Terminates cleanly even in cyclic branch ownership graphs.
 */
function reconcileBranchOwnership(
  rootId: string | null,
  seedNodeIds: Set<string>,
  branchOwners: Map<string, Set<string>>,
  pinnedNodeIds: Set<string>,
): { seedNodeIds: Set<string>; branchOwners: Map<string, Set<string>> } {
  const surviving = new Set<string>();
  if (rootId) surviving.add(rootId);
  for (const id of seedNodeIds) surviving.add(id);
  for (const id of pinnedNodeIds) surviving.add(id);

  let changed = true;
  while (changed) {
    changed = false;
    for (const [owner, owned] of branchOwners.entries()) {
      if (!surviving.has(owner)) continue;
      for (const childId of owned) {
        if (!surviving.has(childId)) {
          surviving.add(childId);
          changed = true;
        }
      }
    }
  }

  const prunedOwners = new Map<string, Set<string>>();
  for (const [owner, owned] of branchOwners.entries()) {
    if (!surviving.has(owner)) continue;
    const kept = new Set<string>();
    for (const childId of owned) {
      if (surviving.has(childId)) kept.add(childId);
    }
    if (kept.size > 0) {
      prunedOwners.set(owner, kept);
    }
  }

  return { seedNodeIds: new Set(seedNodeIds), branchOwners: prunedOwners };
}

/**
 * Determine how many currently visible nodes would be removed if `anchorId` is collapsed.
 */
export function countCollapsibleNodes(
  anchorId: string,
  state: GraphExplorationState,
): number {
  if (!state.branchOwners.has(anchorId)) return 0;
  const before = getVisibleNodeIds(state);
  const after = getVisibleNodeIds(collapseBranch(anchorId, state));
  let removed = 0;
  for (const id of before) {
    if (!after.has(id)) removed += 1;
  }
  return removed;
}

/**
 * Collapse the branch owned by `anchorId`.
 * Removes only nodes exclusively owned by `anchorId` (and cascaded sub-branches that become unanchored),
 * preserving `rootId`, initial seed nodes, nodes owned by other surviving expanded branches,
 * and independently pinned nodes. Safe on cyclic dependencies and never erases the whole graph.
 */
export function collapseBranch(
  anchorId: string,
  state: GraphExplorationState,
): GraphExplorationState {
  const nextState = cloneState(state);
  if (!nextState.branchOwners.has(anchorId)) {
    return nextState;
  }

  nextState.branchOwners.delete(anchorId);
  const reconciled = reconcileBranchOwnership(
    nextState.rootId,
    nextState.seedNodeIds,
    nextState.branchOwners,
    nextState.pinnedNodeIds,
  );
  return {
    rootId: nextState.rootId,
    seedNodeIds: reconciled.seedNodeIds,
    branchOwners: reconciled.branchOwners,
    pinnedNodeIds: nextState.pinnedNodeIds,
  };
}

/**
 * Pin or unpin an entity ID cleanly.
 */
export function togglePinnedNode(
  nodeId: string,
  state: GraphExplorationState,
  forcePin?: boolean,
): GraphExplorationState {
  const nextState = cloneState(state);
  const shouldPin = typeof forcePin === "boolean" ? forcePin : !nextState.pinnedNodeIds.has(nodeId);
  if (shouldPin) {
    nextState.pinnedNodeIds.add(nodeId);
  } else {
    nextState.pinnedNodeIds.delete(nodeId);
  }
  return nextState;
}

/**
 * Pin multiple node IDs (for example when revealing a shortest path) without creating duplicates.
 */
export function pinNodes(
  nodeIds: Iterable<string>,
  state: GraphExplorationState,
): GraphExplorationState {
  const nextState = cloneState(state);
  for (const id of nodeIds) {
    nextState.pinnedNodeIds.add(id);
  }
  return nextState;
}

/**
 * Reconcile exploration state after relationship filters change:
 * - Never adds unconnected nodes.
 * - Drops nodes (from seed and branchOwners) that become isolated (degree 0 under `activeTypes`),
 *   except `rootId` and explicitly `pinnedNodeIds`.
 * - Ensures `rootId` always stays present when set.
 */
export function reconcileStateForActiveTypes(
  state: GraphExplorationState,
  relationships: Relationship[],
  activeTypes: Set<RelationshipType>,
  expandSeedWhenEnabling = false,
): GraphExplorationState {
  const nextState = cloneState(state);
  if (expandSeedWhenEnabling && nextState.rootId) {
    const freshSeed = buildInitialNeighborhood(
      nextState.rootId,
      relationships,
      activeTypes,
      1,
      32,
    );
    for (const id of freshSeed) {
      nextState.seedNodeIds.add(id);
    }
  }

  const candidateVisible = getVisibleNodeIds(nextState);
  const connected = new Set<string>();
  if (nextState.rootId) connected.add(nextState.rootId);
  for (const id of nextState.pinnedNodeIds) connected.add(id);

  // Build active visible adjacency and retain only nodes reachable from root/pinned
  // via active edges (preventing isolated components or orphan nodes after filter removal).
  const adj = new Map<string, string[]>();
  for (const rel of relationships) {
    if (!activeTypes.has(rel.relationship_type as RelationshipType)) continue;
    if (!candidateVisible.has(rel.source_id) || !candidateVisible.has(rel.target_id)) continue;
    const sList = adj.get(rel.source_id) ?? [];
    sList.push(rel.target_id);
    adj.set(rel.source_id, sList);
    const tList = adj.get(rel.target_id) ?? [];
    tList.push(rel.source_id);
    adj.set(rel.target_id, tList);
  }

  const queue = Array.from(connected);
  let head = 0;
  while (head < queue.length) {
    const curr = queue[head++];
    for (const nbr of adj.get(curr) ?? []) {
      if (!connected.has(nbr)) {
        connected.add(nbr);
        queue.push(nbr);
      }
    }
  }

  for (const id of Array.from(nextState.seedNodeIds)) {
    if (!connected.has(id)) nextState.seedNodeIds.delete(id);
  }
  if (nextState.rootId) nextState.seedNodeIds.add(nextState.rootId);

  for (const [owner, owned] of Array.from(nextState.branchOwners.entries())) {
    if (!connected.has(owner)) {
      nextState.branchOwners.delete(owner);
      continue;
    }
    for (const childId of Array.from(owned)) {
      if (!connected.has(childId)) owned.delete(childId);
    }
    if (owned.size === 0) {
      nextState.branchOwners.delete(owner);
    }
  }

  const reconciled = reconcileBranchOwnership(
    nextState.rootId,
    nextState.seedNodeIds,
    nextState.branchOwners,
    nextState.pinnedNodeIds,
  );
  return {
    rootId: nextState.rootId,
    seedNodeIds: reconciled.seedNodeIds,
    branchOwners: reconciled.branchOwners,
    pinnedNodeIds: nextState.pinnedNodeIds,
  };
}

/**
 * Find shortest directed path between `sourceId` and `targetId` across real relationships
 * matching `activeTypes`, using cycle-safe BFS. Never invents edges.
 */
export function findDirectedPath(
  sourceId: string,
  targetId: string,
  relationships: Relationship[],
  activeTypes: Set<RelationshipType>,
): PathResult {
  if (!sourceId || !targetId) {
    return { found: false, nodeIds: [], edgeKeys: new Set(), steps: [] };
  }

  if (sourceId === targetId) {
    return { found: true, nodeIds: [sourceId], edgeKeys: new Set(), steps: [] };
  }

  const adj = new Map<string, Array<{ target: string; type: string }>>();
  for (const rel of relationships) {
    if (!activeTypes.has(rel.relationship_type as RelationshipType)) continue;
    const list = adj.get(rel.source_id) ?? [];
    list.push({ target: rel.target_id, type: rel.relationship_type });
    adj.set(rel.source_id, list);
  }

  const visited = new Set<string>([sourceId]);
  const parent = new Map<string, { prev: string; type: string }>();
  const queue = [sourceId];
  let head = 0;

  while (head < queue.length) {
    const current = queue[head++];
    if (current === targetId) break;
    for (const edge of adj.get(current) ?? []) {
      if (!visited.has(edge.target)) {
        visited.add(edge.target);
        parent.set(edge.target, { prev: current, type: edge.type });
        queue.push(edge.target);
      }
    }
  }

  if (!parent.has(targetId)) {
    return { found: false, nodeIds: [], edgeKeys: new Set(), steps: [] };
  }

  const nodeIds: string[] = [targetId];
  const steps: PathResult["steps"] = [];
  const edgeKeys = new Set<string>();
  let cursor = targetId;

  while (cursor !== sourceId) {
    const link = parent.get(cursor)!;
    nodeIds.push(link.prev);
    steps.push({
      fromId: link.prev,
      toId: cursor,
      relationshipType: link.type,
    });
    edgeKeys.add(edgeKey({ source_id: link.prev, target_id: cursor, relationship_type: link.type }));
    cursor = link.prev;
  }

  nodeIds.reverse();
  steps.reverse();
  return { found: true, nodeIds, edgeKeys, steps };
}
