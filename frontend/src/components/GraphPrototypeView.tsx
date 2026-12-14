import { useEffect, useMemo, useRef, useState } from "react";
import cytoscape, { type Core, type ElementDefinition, type NodeSingular, type StylesheetJsonBlock } from "cytoscape";
import elk from "cytoscape-elk";
import fcose from "cytoscape-fcose";
import type { Entity, Relationship, Summary } from "../api";
import {
  ALL_RELATIONSHIP_TYPES,
  detectCycleEdges,
  edgeKey,
  repoDisplayName,
  type RelationshipType,
} from "../graph";
import {
  collapseBranch,
  countCollapsibleNodes,
  countEntityRelationshipsByType,
  countHiddenNeighbors,
  createExplorationState,
  DEFAULT_EXPAND_LIMIT,
  DEFAULT_INITIAL_MAX_NODES,
  expandBranch,
  filterAndGroupEntities,
  findDirectedPath,
  getVisibleNodeIds,
  pickSuggestedRootEntities,
  pinNodes,
  reconcileStateForActiveTypes,
  togglePinnedNode,
  type EntityTypeFilter,
  type GraphExplorationState,
  type PathResult,
} from "./graphPrototypeHelpers";
import { EmptyAnalysisState, type Screen } from "./Shell";

let cytoscapePluginsRegistered = false;
function ensureCytoscapePlugins() {
  if (cytoscapePluginsRegistered) return;
  const resolvePlugin = (mod: unknown) => {
    if (typeof mod === "function") return mod as cytoscape.Ext;
    if (mod && typeof mod === "object" && "default" in mod && typeof (mod as { default: unknown }).default === "function") {
      return (mod as { default: cytoscape.Ext }).default;
    }
    return null;
  };
  const elkExt = resolvePlugin(elk);
  const fcoseExt = resolvePlugin(fcose);
  if (elkExt) cytoscape.use(elkExt);
  if (fcoseExt) cytoscape.use(fcoseExt);
  cytoscapePluginsRegistered = true;
}

type LayoutEngine = "elk" | "fcose";
type ElkDirection = "RIGHT" | "DOWN";
type LayoutRequest = {
  mode: "full" | "incremental" | "none";
  seedAnchorId?: string;
  randomizeFcose?: boolean;
  focusRootAfter?: boolean;
  seq: number;
};

type HoverTooltipState =
  | {
      kind: "node";
      x: number;
      y: number;
      entity: Entity;
      hiddenCount: number;
    }
  | {
      kind: "edge";
      x: number;
      y: number;
      sourceName: string;
      targetName: string;
      relType: string;
      isCycle: boolean;
    }
  | null;

type GraphPrototypeViewProps = {
  analysis: Summary | null;
  entities: Entity[];
  relationships: Relationship[];
  selectedId: string;
  focusMode: boolean;
  onToggleFocusMode: (next?: boolean) => void;
  onSelectEntity: (id: string) => void;
  onInspectImpact: (id: string) => void;
  onNavigate: (screen: Screen) => void;
};

const INSPECTOR_PAGE_SIZE = 40;

function shortEntityLabel(entity: Entity): string {
  if (entity.name.length <= 24) return entity.name;
  return `${entity.name.slice(0, 22)}..`;
}

function shortFileLoc(entity: Entity): string {
  const parts = entity.file_path.replace(/\\/g, "/").split("/");
  const compact = parts.length > 2 ? `.../${parts.slice(-2).join("/")}` : entity.file_path;
  return `${compact}:${entity.line_number}`;
}

function entityBadgeClass(entityType: string): string {
  const t = entityType.toLowerCase();
  if (t === "class") return "badge badge-indigo";
  if (t === "function") return "badge badge-cyan";
  return "badge badge-neutral";
}

function relTextClass(relType: string): string {
  if (relType === "CALLS") return "c-primary";
  if (relType === "IMPORTS") return "c-secondary";
  if (relType === "INSTANTIATES") return "c-success";
  return "c-muted";
}

function buildCytoscapeStyles(): StylesheetJsonBlock[] {
  return [
    {
      selector: "node",
      style: {
        label: "data(label)",
        "background-color": "#1F2329",
        "border-width": 1.5,
        "border-color": "#525B68",
        color: "#E6EAEF",
        "font-family": "JetBrains Mono, Consolas, monospace",
        "font-size": 11,
        "text-valign": "center",
        "text-halign": "center",
        "text-wrap": "ellipsis",
        "text-max-width": "132px",
        padding: "8px",
        width: "data(nodeWidth)",
        height: "data(nodeHeight)",
        shape: "round-rectangle",
      },
    },
    {
      selector: 'node[entityType = "file"]',
      style: {
        shape: "rectangle",
        "background-color": "#181B1F",
        "border-color": "#525B68",
      },
    },
    {
      selector: 'node[entityType = "class"]',
      style: {
        shape: "cut-rectangle",
        "background-color": "#1F2329",
        "border-color": "#A5B4FC",
      },
    },
    {
      selector: 'node[entityType = "function"]',
      style: {
        shape: "round-rectangle",
        "background-color": "#1F2329",
        "border-color": "#5ED0D8",
      },
    },
    {
      selector: "node.root-node",
      style: {
        "border-width": 2.4,
        "border-color": "#FBBF24",
      },
    },
    {
      selector: "node.pinned-node",
      style: {
        "border-style": "double",
        "border-width": 3,
      },
    },
    {
      selector: "node:selected, node.selected-node",
      style: {
        "background-color": "#134E53",
        "border-color": "#5ED0D8",
        "border-width": 2.6,
        color: "#CCFBF1",
        "z-index": 20,
      },
    },
    {
      selector: "edge",
      style: {
        width: 1.8,
        "curve-style": "bezier",
        "target-arrow-shape": "triangle",
        "arrow-scale": 0.9,
        "line-color": "#5ED0D8",
        "target-arrow-color": "#5ED0D8",
        opacity: 0.9,
      },
    },
    {
      selector: 'edge[relType = "CONTAINS"]',
      style: {
        width: 1.25,
        "line-style": "solid",
        "line-color": "#9AA4B2",
        "target-arrow-color": "#9AA4B2",
        opacity: 0.6,
      },
    },
    {
      selector: 'edge[relType = "IMPORTS"]',
      style: {
        width: 1.8,
        "line-style": "dashed",
        "line-color": "#A5B4FC",
        "target-arrow-color": "#A5B4FC",
      },
    },
    {
      selector: 'edge[relType = "CALLS"]',
      style: {
        width: 1.9,
        "line-style": "solid",
        "line-color": "#5ED0D8",
        "target-arrow-color": "#5ED0D8",
      },
    },
    {
      selector: 'edge[relType = "INSTANTIATES"]',
      style: {
        width: 2.0,
        "line-style": "dotted",
        "line-color": "#34D399",
        "target-arrow-color": "#34D399",
      },
    },
    {
      selector: "edge.cycle-edge",
      style: {
        "line-color": "#FBBF24",
        "target-arrow-color": "#FBBF24",
        "line-style": "dashed",
        width: 2.3,
        "z-index": 12,
      },
    },
    {
      selector: "edge.hovered-edge, edge:selected",
      style: {
        label: "data(relLabel)",
        "font-family": "JetBrains Mono, Consolas, monospace",
        "font-size": 10,
        color: "#E6EAEF",
        "text-background-color": "#181B1F",
        "text-background-opacity": 0.95,
        "text-background-padding": "3px",
        "text-background-shape": "roundrectangle",
        "text-border-width": 1,
        "text-border-color": "#2C323B",
        "text-border-opacity": 1,
        width: 2.8,
        opacity: 1,
        "z-index": 30,
      },
    },
    {
      selector: "node.highlighted-neighbor",
      style: {
        "border-width": 2.2,
        opacity: 1,
        "z-index": 15,
      },
    },
    {
      selector: "edge.highlighted-incoming",
      style: {
        width: 2.6,
        opacity: 1,
        "z-index": 16,
      },
    },
    {
      selector: "edge.highlighted-outgoing",
      style: {
        width: 2.6,
        opacity: 1,
        "z-index": 16,
      },
    },
    {
      selector: "node.path-node",
      style: {
        "background-color": "#382E17",
        "border-color": "#FBBF24",
        "border-width": 2.5,
        color: "#FEF3C7",
        "z-index": 25,
      },
    },
    {
      selector: "edge.path-edge",
      style: {
        "line-color": "#FBBF24",
        "target-arrow-color": "#FBBF24",
        width: 3.1,
        opacity: 1,
        "z-index": 24,
      },
    },
    {
      selector: ".dimmed",
      style: {
        opacity: 0.14,
      },
    },
  ];
}

function deduplicateRelationships(items: Relationship[]): Relationship[] {
  const seen = new Set<string>();
  const unique: Relationship[] = [];
  for (const rel of items) {
    const k = edgeKey(rel);
    if (!seen.has(k)) {
      seen.add(k);
      unique.push(rel);
    }
  }
  return unique;
}

/**
 * Place newly introduced nodes around their nearest positioned anchor without moving existing nodes.
 */
function computeIncrementalPosition(
  cy: Core,
  newNodeId: string,
  indexInBatch: number,
  batchSize: number,
  seedAnchorId: string | undefined,
  visibleRelationships: Relationship[],
  elkDirection: ElkDirection,
  placedOffsets: Array<{ x: number; y: number }>,
): { x: number; y: number } {
  let anchorNode: NodeSingular | null = null;

  if (seedAnchorId) {
    const candidate = cy.getElementById(seedAnchorId);
    if (candidate.nonempty()) anchorNode = candidate as NodeSingular;
  }

  if (!anchorNode) {
    for (const rel of visibleRelationships) {
      const otherId =
        rel.source_id === newNodeId
          ? rel.target_id
          : rel.target_id === newNodeId
            ? rel.source_id
            : null;
      if (!otherId) continue;
      const other = cy.getElementById(otherId);
      if (other.nonempty()) {
        anchorNode = other as NodeSingular;
        break;
      }
    }
  }

  const basePos = anchorNode ? anchorNode.position() : { x: 0, y: 0 };
  const centeredIndex = indexInBatch - (batchSize - 1) / 2;

  let x =
    elkDirection === "RIGHT"
      ? basePos.x + 230
      : basePos.x + centeredIndex * 180;
  let y =
    elkDirection === "RIGHT"
      ? basePos.y + centeredIndex * 58
      : basePos.y + 115;

  const occupied: Array<{ x: number; y: number }> = [...placedOffsets];
  cy.nodes().forEach((n) => {
    occupied.push(n.position());
  });

  for (let attempt = 0; attempt < 18; attempt += 1) {
    const collides = occupied.some(
      (pos) => Math.abs(pos.x - x) < 130 && Math.abs(pos.y - y) < 42,
    );
    if (!collides) break;
    if (elkDirection === "RIGHT") {
      y += 52;
      if (attempt % 6 === 5) {
        x += 190;
        y = basePos.y + centeredIndex * 58;
      }
    } else {
      x += 170;
      if (attempt % 6 === 5) {
        y += 88;
        x = basePos.x + centeredIndex * 180;
      }
    }
  }

  return { x, y };
}

export function GraphPrototypeView({
  analysis,
  entities,
  relationships,
  selectedId,
  focusMode,
  onToggleFocusMode,
  onSelectEntity,
  onInspectImpact,
  onNavigate,
}: GraphPrototypeViewProps) {
  ensureCytoscapePlugins();

  const containerRef = useRef<HTMLDivElement | null>(null);
  const minimapRef = useRef<HTMLCanvasElement | null>(null);
  const cyRef = useRef<Core | null>(null);
  const prevFocusModeRef = useRef<boolean>(focusMode);

  const entityMap = useMemo(() => new Map(entities.map((e) => [e.id, e])), [entities]);

  // Restore old GraphView default: all 4 relationship types active initially
  const [activeTypes, setActiveTypes] = useState<Set<RelationshipType>>(
    () => new Set<RelationshipType>(ALL_RELATIONSHIP_TYPES),
  );
  const [exploration, setExploration] = useState<GraphExplorationState>(() =>
    createExplorationState(null, [], new Set()),
  );
  const [initialHops, setInitialHops] = useState<1 | 2>(1);
  const [fullGraphOverride, setFullGraphOverride] = useState(false);

  // Default to ELK Layered Left-Right for dependency readability
  const [layoutEngine, setLayoutEngine] = useState<LayoutEngine>("elk");
  const [elkDirection, setElkDirection] = useState<ElkDirection>("RIGHT");
  const [layoutRequest, setLayoutRequest] = useState<LayoutRequest>({
    mode: "full",
    randomizeFcose: true,
    seq: 0,
  });

  const [lastLayoutMs, setLastLayoutMs] = useState<number | null>(null);
  const [lastLayoutStatus, setLastLayoutStatus] = useState<string>("idle");
  const [zoomPercent, setZoomPercent] = useState<number>(100);

  // Full repository entity selector + filtering state
  const [entityQuery, setEntityQuery] = useState("");
  const [entityTypeFilter, setEntityTypeFilter] = useState<EntityTypeFilter>("all");
  const [searchOpen, setSearchOpen] = useState(false);

  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [showMinimap, setShowMinimap] = useState(true);
  const [showCycles, setShowCycles] = useState(true);
  const [hoverTooltip, setHoverTooltip] = useState<HoverTooltipState>(null);

  const [pathTargetId, setPathTargetId] = useState<string>("");
  const [pathQuery, setPathQuery] = useState<string>("");
  const [pathDropdownOpen, setPathDropdownOpen] = useState(false);
  const [activePath, setActivePath] = useState<PathResult | null>(null);

  const [includeFilteredInInspector, setIncludeFilteredInInspector] = useState(false);
  const [incomingLimit, setIncomingLimit] = useState(INSPECTOR_PAGE_SIZE);
  const [outgoingLimit, setOutgoingLimit] = useState(INSPECTOR_PAGE_SIZE);

  // Initialize / validate exploration state when analysis changes (never carry stale IDs across repos)
  useEffect(() => {
    setHoverTooltip(null);
    setActivePath(null);
    setPathTargetId("");
    setPathQuery("");
    setPathDropdownOpen(false);
    setEntityQuery("");
    setEntityTypeFilter("all");
    setSearchOpen(false);
    setFullGraphOverride(false);

    if (!analysis || entities.length === 0) {
      setExploration(createExplorationState(null, [], new Set()));
      return;
    }

    const defaultTypes = new Set<RelationshipType>(ALL_RELATIONSHIP_TYPES);
    setActiveTypes(defaultTypes);

    if (selectedId && entityMap.has(selectedId)) {
      setExploration(
        createExplorationState(
          selectedId,
          relationships,
          defaultTypes,
          initialHops,
          DEFAULT_INITIAL_MAX_NODES,
        ),
      );
      setLayoutRequest((prev) => ({
        mode: "full",
        randomizeFcose: true,
        focusRootAfter: true,
        seq: prev.seq + 1,
      }));
    } else {
      if (selectedId) {
        onSelectEntity("");
      }
      setExploration(createExplorationState(null, [], defaultTypes));
    }
    // Intentionally scoped to analysis change so in-session exploration is preserved.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis?.analysis_id]);

  // Reset inspector pagination whenever selected entity changes
  useEffect(() => {
    setIncomingLimit(INSPECTOR_PAGE_SIZE);
    setOutgoingLimit(INSPECTOR_PAGE_SIZE);
  }, [selectedId]);

  // Escape key exits Focus Mode cleanly
  useEffect(() => {
    if (!focusMode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onToggleFocusMode(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [focusMode, onToggleFocusMode]);

  const entityCountsByType = useMemo(() => {
    let file = 0;
    let cls = 0;
    let fn = 0;
    for (const entity of entities) {
      const t = entity.entity_type.toLowerCase();
      if (t === "file") file += 1;
      else if (t === "class") cls += 1;
      else fn += 1;
    }
    return { all: entities.length, file, class: cls, function: fn };
  }, [entities]);

  const groupedPicker = useMemo(
    () => filterAndGroupEntities(entities, entityQuery, entityTypeFilter, 16),
    [entities, entityQuery, entityTypeFilter],
  );

  const suggestedRoots = useMemo(
    () => pickSuggestedRootEntities(entities, relationships, 6),
    [entities, relationships],
  );

  const effectiveVisibleIds = useMemo(() => {
    if (fullGraphOverride) {
      return new Set(entities.map((e) => e.id));
    }
    return getVisibleNodeIds(exploration);
  }, [fullGraphOverride, entities, exploration]);

  const visibleEntities = useMemo(
    () => entities.filter((e) => effectiveVisibleIds.has(e.id)),
    [entities, effectiveVisibleIds],
  );

  const visibleRelationships = useMemo(
    () =>
      deduplicateRelationships(
        relationships.filter(
          (rel) =>
            activeTypes.has(rel.relationship_type as RelationshipType) &&
            effectiveVisibleIds.has(rel.source_id) &&
            effectiveVisibleIds.has(rel.target_id),
        ),
      ),
    [relationships, activeTypes, effectiveVisibleIds],
  );

  const cycleKeys = useMemo(
    () => detectCycleEdges(visibleEntities.map((e) => e.id), visibleRelationships),
    [visibleEntities, visibleRelationships],
  );

  const cycleNodeIds = useMemo(() => {
    const ids = new Set<string>();
    for (const rel of visibleRelationships) {
      if (cycleKeys.has(edgeKey(rel))) {
        ids.add(rel.source_id);
        ids.add(rel.target_id);
      }
    }
    return ids;
  }, [visibleRelationships, cycleKeys]);

  const rootId = exploration.rootId ?? "";
  const selectedEntity = entityMap.get(selectedId) ?? entityMap.get(rootId) ?? null;

  const selectedEntityRelSummary = useMemo(() => {
    if (!selectedEntity) return null;
    return countEntityRelationshipsByType(selectedEntity.id, relationships);
  }, [selectedEntity, relationships]);

  const pathTargetMatches = useMemo(() => {
    const q = pathQuery.trim().toLowerCase();
    if (!q || !pathDropdownOpen) return [];
    return entities
      .filter(
        (e) =>
          e.id !== selectedEntity?.id &&
          (e.name.toLowerCase().includes(q) || e.file_path.toLowerCase().includes(q)),
      )
      .slice(0, 14);
  }, [entities, pathQuery, pathDropdownOpen, selectedEntity?.id]);

  // Draw lightweight minimap onto canvas
  function renderMinimap() {
    const canvas = minimapRef.current;
    const cy = cyRef.current;
    if (!canvas || !cy || !showMinimap) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "#0C0E10";
    ctx.fillRect(0, 0, width, height);

    const nodes = cy.nodes();
    if (nodes.length === 0) return;

    const bb = nodes.boundingBox({});
    const ext = cy.extent();
    const minX = Math.min(bb.x1, ext.x1) - 24;
    const minY = Math.min(bb.y1, ext.y1) - 24;
    const maxX = Math.max(bb.x2, ext.x2) + 24;
    const maxY = Math.max(bb.y2, ext.y2) + 24;
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const scale = Math.min((width - 12) / spanX, (height - 12) / spanY);
    const offsetX = (width - spanX * scale) / 2;
    const offsetY = (height - spanY * scale) / 2;

    const mapX = (x: number) => offsetX + (x - minX) * scale;
    const mapY = (y: number) => offsetY + (y - minY) * scale;

    ctx.strokeStyle = "rgba(94, 208, 216, 0.22)";
    ctx.lineWidth = 0.7;
    cy.edges().forEach((edge) => {
      const s = edge.source().position();
      const t = edge.target().position();
      ctx.beginPath();
      ctx.moveTo(mapX(s.x), mapY(s.y));
      ctx.lineTo(mapX(t.x), mapY(t.y));
      ctx.stroke();
    });

    nodes.forEach((node) => {
      const p = node.position();
      const isSelected = node.id() === selectedEntity?.id;
      ctx.fillStyle = isSelected ? "#5ED0D8" : "#9AA4B2";
      ctx.fillRect(mapX(p.x) - 1.5, mapY(p.y) - 1.5, isSelected ? 4 : 3, isSelected ? 4 : 3);
    });

    const vx = mapX(ext.x1);
    const vy = mapY(ext.y1);
    const vw = Math.max(8, ext.w * scale);
    const vh = Math.max(8, ext.h * scale);
    ctx.strokeStyle = "#5ED0D8";
    ctx.lineWidth = 1.25;
    ctx.strokeRect(vx, vy, vw, vh);
    ctx.fillStyle = "rgba(94, 208, 216, 0.08)";
    ctx.fillRect(vx, vy, vw, vh);
  }

  function ensureSafeViewportAfterResize(refitIfClipped: boolean) {
    const cy = cyRef.current;
    if (!cy) return;
    cy.resize();
    if (cy.nodes().length === 0) {
      renderMinimap();
      return;
    }

    if (refitIfClipped) {
      const bb = cy.nodes().boundingBox({});
      const ext = cy.extent();
      const isClipped =
        bb.x1 < ext.x1 || bb.x2 > ext.x2 || bb.y1 < ext.y1 || bb.y2 > ext.y2;
      if (isClipped) {
        cy.fit(undefined, 36);
      } else {
        cy.center();
      }
      setZoomPercent(Math.round(cy.zoom() * 100));
    }

    renderMinimap();
  }

  // Mount Cytoscape instance once per analysis
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const cy = cytoscape({
      container,
      elements: [],
      style: buildCytoscapeStyles(),
      minZoom: 0.12,
      maxZoom: 3.0,
      wheelSensitivity: 0.22,
      boxSelectionEnabled: false,
    });

    cyRef.current = cy;

    const handleZoomOrPan = () => {
      setZoomPercent(Math.round(cy.zoom() * 100));
      renderMinimap();
    };

    const handleRender = () => {
      renderMinimap();
    };

    cy.on("zoom pan", handleZoomOrPan);
    cy.on("render", handleRender);

    return () => {
      cy.off("zoom pan", handleZoomOrPan);
      cy.off("render", handleRender);
      cy.destroy();
      cyRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis?.analysis_id]);

  // Attach interactive node/edge/tooltip handlers
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;

    const onNodeTap = (event: cytoscape.EventObject) => {
      const id = event.target.id();
      if (activePath && id !== selectedEntity?.id) {
        setActivePath(null);
      }
      onSelectEntity(id);
    };

    const onNodeDblTap = (event: cytoscape.EventObject) => {
      const id = event.target.id();
      expandNodeNeighbors(id);
    };

    const onNodeOver = (event: cytoscape.EventObject) => {
      const id = event.target.id();
      const entity = entityMap.get(id);
      if (!entity) return;
      const hiddenCount = fullGraphOverride
        ? 0
        : countHiddenNeighbors(id, effectiveVisibleIds, relationships, activeTypes);
      const pos = event.renderedPosition ?? { x: 16, y: 16 };
      setHoverTooltip({
        kind: "node",
        x: pos.x,
        y: pos.y,
        entity,
        hiddenCount,
      });
    };

    const onEdgeOver = (event: cytoscape.EventObject) => {
      const edge = event.target;
      edge.addClass("hovered-edge");
      const src = entityMap.get(edge.data("source"));
      const tgt = entityMap.get(edge.data("target"));
      const relType = String(edge.data("relType") ?? "");
      const pos = event.renderedPosition ?? { x: 16, y: 16 };
      setHoverTooltip({
        kind: "edge",
        x: pos.x,
        y: pos.y,
        sourceName: src?.name ?? String(edge.data("source")),
        targetName: tgt?.name ?? String(edge.data("target")),
        relType,
        isCycle: cycleKeys.has(edge.id()),
      });
    };

    const onElementOut = (event: cytoscape.EventObject) => {
      event.target.removeClass("hovered-edge");
      setHoverTooltip(null);
    };

    const onCanvasTap = (event: cytoscape.EventObject) => {
      if (event.target === cy) {
        setActivePath(null);
        setPathDropdownOpen(false);
        setSearchOpen(false);
      }
    };

    cy.on("tap", "node", onNodeTap);
    cy.on("dbltap", "node", onNodeDblTap);
    cy.on("mouseover", "node", onNodeOver);
    cy.on("mouseover", "edge", onEdgeOver);
    cy.on("mouseout", "node, edge", onElementOut);
    cy.on("tap", onCanvasTap);

    return () => {
      cy.off("tap", "node", onNodeTap);
      cy.off("dbltap", "node", onNodeDblTap);
      cy.off("mouseover", "node", onNodeOver);
      cy.off("mouseover", "edge", onEdgeOver);
      cy.off("mouseout", "node, edge", onElementOut);
      cy.off("tap", onCanvasTap);
    };
  });

  // Incremental diff sync + layout execution
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;

    const desiredNodeIds = new Set(visibleEntities.map((e) => e.id));
    const desiredEdgeMap = new Map<string, Relationship>();
    for (const rel of visibleRelationships) {
      desiredEdgeMap.set(edgeKey(rel), rel);
    }

    const newNodeIds: string[] = [];
    const newNodeDefs: ElementDefinition[] = [];
    const placedPositions: Array<{ x: number; y: number }> = [];

    cy.batch(() => {
      cy.nodes().forEach((node) => {
        if (!desiredNodeIds.has(node.id())) {
          node.remove();
        }
      });

      cy.edges().forEach((edge) => {
        if (!desiredEdgeMap.has(edge.id())) {
          edge.remove();
        }
      });

      const missingEntities: Entity[] = [];
      for (const entity of visibleEntities) {
        const label = shortEntityLabel(entity);
        const hidden = fullGraphOverride
          ? 0
          : countHiddenNeighbors(entity.id, effectiveVisibleIds, relationships, activeTypes);
        const displayLabel = hidden > 0 ? `${label} (+${hidden})` : label;
        const estimatedWidth = Math.min(200, Math.max(92, displayLabel.length * 7.2 + 24));
        const nodeHeight = entity.entity_type.toLowerCase() === "file" ? 34 : 36;

        const existing = cy.getElementById(entity.id);
        if (existing.nonempty()) {
          existing.data({
            label: displayLabel,
            entityType: entity.entity_type.toLowerCase(),
            filePath: entity.file_path,
            nodeWidth: estimatedWidth,
            nodeHeight,
          });
        } else {
          missingEntities.push(entity);
        }
      }

      missingEntities.forEach((entity, idx) => {
        const label = shortEntityLabel(entity);
        const hidden = fullGraphOverride
          ? 0
          : countHiddenNeighbors(entity.id, effectiveVisibleIds, relationships, activeTypes);
        const displayLabel = hidden > 0 ? `${label} (+${hidden})` : label;
        const estimatedWidth = Math.min(200, Math.max(92, displayLabel.length * 7.2 + 24));
        const pos = computeIncrementalPosition(
          cy,
          entity.id,
          idx,
          missingEntities.length,
          layoutRequest.seedAnchorId,
          visibleRelationships,
          elkDirection,
          placedPositions,
        );
        placedPositions.push(pos);
        newNodeIds.push(entity.id);
        newNodeDefs.push({
          group: "nodes",
          data: {
            id: entity.id,
            label: displayLabel,
            entityType: entity.entity_type.toLowerCase(),
            filePath: entity.file_path,
            nodeWidth: estimatedWidth,
            nodeHeight: entity.entity_type.toLowerCase() === "file" ? 34 : 36,
          },
          position: pos,
        });
      });

      const newEdgeDefs: ElementDefinition[] = [];
      for (const [id, rel] of desiredEdgeMap.entries()) {
        const isCycle = cycleKeys.has(id);
        const relLabel = isCycle ? `CYCLE (${rel.relationship_type})` : rel.relationship_type;
        const existingEdge = cy.getElementById(id);
        if (existingEdge.nonempty()) {
          existingEdge.data({ relLabel });
        } else {
          newEdgeDefs.push({
            group: "edges",
            data: {
              id,
              source: rel.source_id,
              target: rel.target_id,
              relType: rel.relationship_type,
              relLabel,
            },
          });
        }
      }

      if (newNodeDefs.length > 0 || newEdgeDefs.length > 0) {
        cy.add([...newNodeDefs, ...newEdgeDefs]);
      }
    });

    if (cy.elements().length === 0) {
      setLastLayoutMs(0);
      setLastLayoutStatus("empty");
      renderMinimap();
      return;
    }

    if (layoutRequest.mode !== "full") {
      setLastLayoutStatus("ready");
      if (layoutRequest.mode === "incremental" && newNodeIds.length > 0) {
        const ext = cy.extent();
        let outOfView = false;
        for (const id of newNodeIds) {
          const p = cy.getElementById(id).position();
          if (p.x < ext.x1 || p.x > ext.x2 || p.y < ext.y1 || p.y > ext.y2) {
            outOfView = true;
            break;
          }
        }
        if (outOfView && layoutRequest.seedAnchorId) {
          const anchorEl = cy.getElementById(layoutRequest.seedAnchorId);
          if (anchorEl.nonempty()) {
            const addedIdSet = new Set(newNodeIds);
            const addedCollection = cy
              .nodes()
              .filter((node) => addedIdSet.has(node.id()))
              .union(anchorEl);
            cy.animate({
              fit: { eles: addedCollection, padding: 56 },
              duration: 200,
            });
          }
        }
      }
      renderMinimap();
      return;
    }

    let cancelled = false;
    setLastLayoutStatus("running");
    const startedAt = performance.now();

    const layoutOptions =
      layoutEngine === "elk"
        ? {
            name: "elk",
            fit: true,
            padding: 36,
            animate: false,
            nodeDimensionsIncludeLabels: true,
            elk: {
              algorithm: "layered",
              "elk.direction": elkDirection,
              "elk.spacing.nodeNode": "32",
              "elk.layered.spacing.nodeNodeBetweenLayers": "54",
              "elk.edgeRouting": "SPLINES",
            },
          }
        : {
            name: "fcose",
            fit: true,
            padding: 36,
            animate: false,
            quality: "default",
            randomize: Boolean(layoutRequest.randomizeFcose),
            nodeDimensionsIncludeLabels: true,
            idealEdgeLength: 105,
            nodeRepulsion: 5200,
          };

    const layout = cy.layout(layoutOptions as cytoscape.LayoutOptions);
    layout.one("layoutstop", () => {
      if (cancelled) return;
      const elapsed = Math.round((performance.now() - startedAt) * 10) / 10;
      setLastLayoutMs(elapsed);
      setLastLayoutStatus("ready");
      if (layoutRequest.focusRootAfter && rootId) {
        const rootEl = cy.getElementById(rootId);
        if (rootEl.nonempty()) {
          const neighborhood = rootEl.closedNeighborhood();
          if (cy.nodes().length > 48) {
            cy.fit(neighborhood, 48);
          }
        }
      }
      setZoomPercent(Math.round(cy.zoom() * 100));
      renderMinimap();
    });
    layout.run();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutRequest, visibleEntities, visibleRelationships, layoutEngine, elkDirection]);

  // Apply selection, pins, neighborhood highlighting, dimming, cycles, and path classes
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy) return;

    cy.batch(() => {
      cy.elements().removeClass(
        "root-node pinned-node selected-node highlighted-neighbor highlighted-incoming highlighted-outgoing cycle-edge path-node path-edge dimmed",
      );

      if (rootId) {
        cy.getElementById(rootId).addClass("root-node");
      }

      for (const pinnedId of exploration.pinnedNodeIds) {
        const el = cy.getElementById(pinnedId);
        if (el.nonempty()) el.addClass("pinned-node");
      }

      if (showCycles && cycleKeys.size > 0) {
        cy.edges().forEach((edge) => {
          if (cycleKeys.has(edge.id())) {
            edge.addClass("cycle-edge");
          }
        });
      }

      if (activePath && activePath.found && activePath.nodeIds.length > 0) {
        const pathNodes = new Set(activePath.nodeIds);
        cy.elements().addClass("dimmed");
        cy.nodes().forEach((node) => {
          if (pathNodes.has(node.id())) {
            node.removeClass("dimmed").addClass("path-node");
          }
        });
        cy.edges().forEach((edge) => {
          if (activePath.edgeKeys.has(edge.id())) {
            edge.removeClass("dimmed").addClass("path-edge");
          }
        });
        return;
      }

      if (selectedEntity) {
        const selNode = cy.getElementById(selectedEntity.id);
        if (selNode.nonempty()) {
          const incomers = selNode.incomers();
          const outgoers = selNode.outgoers();
          cy.elements().addClass("dimmed");
          selNode.removeClass("dimmed").addClass("selected-node");
          incomers.nodes().removeClass("dimmed").addClass("highlighted-neighbor");
          outgoers.nodes().removeClass("dimmed").addClass("highlighted-neighbor");
          incomers.edges().removeClass("dimmed").addClass("highlighted-incoming");
          outgoers.edges().removeClass("dimmed").addClass("highlighted-outgoing");
        }
      }
    });

    renderMinimap();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedEntity,
    rootId,
    exploration.pinnedNodeIds,
    showCycles,
    cycleKeys,
    activePath,
    visibleEntities,
    visibleRelationships,
    showMinimap,
  ]);

  // ResizeObserver + focusMode/inspector resize handling
  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver(() => {
      ensureSafeViewportAfterResize(false);
    });
    observer.observe(container);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis?.analysis_id]);

  useEffect(() => {
    const toggledFocus = prevFocusModeRef.current !== focusMode;
    prevFocusModeRef.current = focusMode;
    let timerId: number | undefined;
    const raf = window.requestAnimationFrame(() => {
      timerId = window.setTimeout(() => {
        ensureSafeViewportAfterResize(toggledFocus);
      }, 40);
    });
    return () => {
      window.cancelAnimationFrame(raf);
      if (timerId !== undefined) window.clearTimeout(timerId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusMode, inspectorOpen]);

  function startFromEntity(entityId: string, hopsOverride?: 1 | 2) {
    if (!entityId) {
      setExploration(createExplorationState(null, [], activeTypes));
      setActivePath(null);
      setPathTargetId("");
      setPathQuery("");
      setPathDropdownOpen(false);
      setFullGraphOverride(false);
      onSelectEntity("");
      return;
    }

    const hops = hopsOverride ?? initialHops;
    setFullGraphOverride(false);
    setActivePath(null);
    setPathTargetId("");
    setPathQuery("");
    setPathDropdownOpen(false);
    setSearchOpen(false);
    setHoverTooltip(null);
    setExploration(
      createExplorationState(
        entityId,
        relationships,
        activeTypes,
        hops,
        DEFAULT_INITIAL_MAX_NODES,
      ),
    );
    setLayoutRequest((prev) => ({
      mode: "full",
      randomizeFcose: true,
      focusRootAfter: true,
      seq: prev.seq + 1,
    }));
    onSelectEntity(entityId);
  }

  function expandNodeNeighbors(entityId: string) {
    const result = expandBranch(
      entityId,
      exploration,
      relationships,
      activeTypes,
      DEFAULT_EXPAND_LIMIT,
    );
    setFullGraphOverride(false);
    setExploration(result.state);
    setLayoutRequest((prev) => ({
      mode: "incremental",
      seedAnchorId: entityId,
      seq: prev.seq + 1,
    }));
  }

  function handleCollapseNode(entityId: string) {
    setFullGraphOverride(false);
    const nextState = collapseBranch(entityId, exploration);
    const nextVisible = getVisibleNodeIds(nextState);
    setExploration(nextState);
    setLayoutRequest((prev) => ({
      mode: "none",
      seq: prev.seq + 1,
    }));
    if (selectedEntity && !nextVisible.has(selectedEntity.id) && nextState.rootId) {
      onSelectEntity(nextState.rootId);
    }
  }

  function toggleRelationType(type: RelationshipType) {
    const enabling = !activeTypes.has(type);
    const nextTypes = new Set(activeTypes);
    if (enabling) {
      nextTypes.add(type);
    } else {
      nextTypes.delete(type);
    }

    setActiveTypes(nextTypes);
    setActivePath(null);

    if (fullGraphOverride || !rootId) {
      setLayoutRequest((prev) => ({ mode: "none", seq: prev.seq + 1 }));
      return;
    }

    const nextExploration = reconcileStateForActiveTypes(
      exploration,
      relationships,
      nextTypes,
      enabling,
    );
    const nextVisible = getVisibleNodeIds(nextExploration);
    setExploration(nextExploration);
    setLayoutRequest((prev) => ({
      mode: enabling ? "incremental" : "none",
      seedAnchorId: nextExploration.rootId ?? undefined,
      seq: prev.seq + 1,
    }));

    if (selectedEntity && !nextVisible.has(selectedEntity.id) && nextExploration.rootId) {
      onSelectEntity(nextExploration.rootId);
    }
  }

  function applyRelationshipPreset(nextTypes: Set<RelationshipType>, expand: boolean) {
    setActiveTypes(nextTypes);
    setActivePath(null);

    if (fullGraphOverride || !rootId) {
      setLayoutRequest((prev) => ({ mode: "none", seq: prev.seq + 1 }));
      return;
    }

    const nextExploration = reconcileStateForActiveTypes(
      exploration,
      relationships,
      nextTypes,
      expand,
    );
    const nextVisible = getVisibleNodeIds(nextExploration);
    setExploration(nextExploration);
    setLayoutRequest((prev) => ({
      mode: expand ? "incremental" : "none",
      seedAnchorId: nextExploration.rootId ?? undefined,
      seq: prev.seq + 1,
    }));

    if (selectedEntity && !nextVisible.has(selectedEntity.id) && nextExploration.rootId) {
      onSelectEntity(nextExploration.rootId);
    }
  }

  function handleHighlightPath(targetId: string) {
    const sourceId = selectedEntity?.id || rootId;
    if (!sourceId || !targetId) return;
    setPathTargetId(targetId);
    setPathDropdownOpen(false);
    const result = findDirectedPath(sourceId, targetId, relationships, activeTypes);
    setActivePath(result);
    if (result.found) {
      setFullGraphOverride(false);
      setExploration((prev) => pinNodes(result.nodeIds, prev));
      setLayoutRequest((prev) => ({
        mode: "incremental",
        seedAnchorId: sourceId,
        seq: prev.seq + 1,
      }));
    }
  }

  function clearActivePath() {
    setActivePath(null);
    setPathTargetId("");
    setPathQuery("");
    setPathDropdownOpen(false);
  }

  function zoomBy(factor: number) {
    const cy = cyRef.current;
    if (!cy) return;
    cy.zoom({
      level: cy.zoom() * factor,
      renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
    });
  }

  function fitCanvas() {
    const cy = cyRef.current;
    if (!cy) return;
    cy.fit(undefined, 36);
  }

  function handleMinimapClick(event: React.MouseEvent<HTMLCanvasElement>) {
    const cy = cyRef.current;
    const canvas = minimapRef.current;
    if (!cy || !canvas || cy.nodes().length === 0) return;

    const rect = canvas.getBoundingClientRect();
    const clickX = event.clientX - rect.left;
    const clickY = event.clientY - rect.top;

    const bb = cy.nodes().boundingBox({});
    const ext = cy.extent();
    const minX = Math.min(bb.x1, ext.x1) - 24;
    const minY = Math.min(bb.y1, ext.y1) - 24;
    const maxX = Math.max(bb.x2, ext.x2) + 24;
    const maxY = Math.max(bb.y2, ext.y2) + 24;
    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const scale = Math.min((canvas.width - 12) / spanX, (canvas.height - 12) / spanY);
    const offsetX = (canvas.width - spanX * scale) / 2;
    const offsetY = (canvas.height - spanY * scale) / 2;

    const graphX = (clickX - offsetX) / scale + minX;
    const graphY = (clickY - offsetY) / scale + minY;
    const zoom = cy.zoom();

    cy.animate({
      pan: {
        x: cy.width() / 2 - graphX * zoom,
        y: cy.height() / 2 - graphY * zoom,
      },
      duration: 180,
    });
  }

  const allIncomingForSelected = useMemo(() => {
    if (!selectedEntity) return [];
    return deduplicateRelationships(
      relationships.filter((r) => r.target_id === selectedEntity.id),
    );
  }, [relationships, selectedEntity]);

  const allOutgoingForSelected = useMemo(() => {
    if (!selectedEntity) return [];
    return deduplicateRelationships(
      relationships.filter((r) => r.source_id === selectedEntity.id),
    );
  }, [relationships, selectedEntity]);

  const incomingForSelected = useMemo(() => {
    if (includeFilteredInInspector) return allIncomingForSelected;
    return allIncomingForSelected.filter((r) =>
      activeTypes.has(r.relationship_type as RelationshipType),
    );
  }, [allIncomingForSelected, includeFilteredInInspector, activeTypes]);

  const outgoingForSelected = useMemo(() => {
    if (includeFilteredInInspector) return allOutgoingForSelected;
    return allOutgoingForSelected.filter((r) =>
      activeTypes.has(r.relationship_type as RelationshipType),
    );
  }, [allOutgoingForSelected, includeFilteredInInspector, activeTypes]);

  const hiddenFilteredInspectorCount = useMemo(() => {
    const activeTotal =
      allIncomingForSelected.filter((r) =>
        activeTypes.has(r.relationship_type as RelationshipType),
      ).length +
      allOutgoingForSelected.filter((r) =>
        activeTypes.has(r.relationship_type as RelationshipType),
      ).length;
    return Math.max(0, allIncomingForSelected.length + allOutgoingForSelected.length - activeTotal);
  }, [allIncomingForSelected, allOutgoingForSelected, activeTypes]);

  const hiddenNeighborsOfSelected = useMemo(() => {
    if (!selectedEntity || fullGraphOverride) return 0;
    return countHiddenNeighbors(selectedEntity.id, effectiveVisibleIds, relationships, activeTypes);
  }, [selectedEntity, fullGraphOverride, effectiveVisibleIds, relationships, activeTypes]);

  const collapsibleCountOfSelected = useMemo(() => {
    if (!selectedEntity || fullGraphOverride) return 0;
    return countCollapsibleNodes(selectedEntity.id, exploration);
  }, [selectedEntity, fullGraphOverride, exploration]);

  const isSelectedPinned = selectedEntity ? exploration.pinnedNodeIds.has(selectedEntity.id) : false;

  const filteredOutRelNotice = useMemo(() => {
    if (!selectedEntity || !selectedEntityRelSummary) return null;
    if (visibleRelationships.length > 0) return null;
    const totalAnyType =
      selectedEntityRelSummary.CONTAINS +
      selectedEntityRelSummary.IMPORTS +
      selectedEntityRelSummary.CALLS +
      selectedEntityRelSummary.INSTANTIATES;
    if (totalAnyType === 0) {
      return {
        hasHiddenTypes: false,
        message: `${selectedEntity.name} has no incoming or outgoing relationships in this repository.`,
      };
    }
    const hiddenBreakdown = ALL_RELATIONSHIP_TYPES.filter(
      (t) => !activeTypes.has(t) && selectedEntityRelSummary[t] > 0,
    ).map((t) => `${selectedEntityRelSummary[t]} ${t}`);
    if (hiddenBreakdown.length === 0) return null;
    return {
      hasHiddenTypes: true,
      message: `No relationships visible under current filters (${hiddenBreakdown.join(", ")} hidden).`,
    };
  }, [selectedEntity, selectedEntityRelSummary, visibleRelationships.length, activeTypes]);

  if (!analysis) {
    return (
      <main className="main-scroll">
        <div className="content-frame">
          <EmptyAnalysisState onGoToRepo={() => onNavigate("Repository")} />
        </div>
      </main>
    );
  }

  return (
    <main className={focusMode ? "proto-workspace focus-mode" : "proto-workspace"}>
      {/* Restored Old Graph Toolbar + Cytoscape Engine Controls */}
      <div className="proto-toolbar" role="toolbar" aria-label="Graph controls">
        {/* Entity Browser + Search */}
        <div className="proto-toolbar-group proto-selector-cluster">
          <div className="zoom-group" role="group" aria-label="Filter entities by kind">
            {(
              [
                { id: "all", label: `All (${entityCountsByType.all})` },
                { id: "file", label: `Files (${entityCountsByType.file})` },
                { id: "class", label: `Classes (${entityCountsByType.class})` },
                { id: "function", label: `Fn (${entityCountsByType.function})` },
              ] as const
            ).map((kind) => (
              <button
                key={kind.id}
                type="button"
                className={entityTypeFilter === kind.id ? "filter-pill on-CALLS" : "filter-pill"}
                aria-pressed={entityTypeFilter === kind.id}
                onClick={() => setEntityTypeFilter(kind.id)}
              >
                {kind.label}
              </button>
            ))}
          </div>

          <div className="proto-search-wrap">
            <label htmlFor="graph-entity-search" className="sr-only">
              Filter entities by name or path
            </label>
            <input
              id="graph-entity-search"
              type="search"
              className="text-input proto-search-input"
              value={entityQuery}
              onFocus={() => {
                if (entityQuery.trim().length > 0) setSearchOpen(true);
              }}
              onChange={(e) => {
                const val = e.target.value;
                setEntityQuery(val);
                setSearchOpen(val.trim().length > 0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && groupedPicker.quickJump.length > 0) {
                  e.preventDefault();
                  startFromEntity(groupedPicker.quickJump[0].id);
                } else if (e.key === "Escape") {
                  setSearchOpen(false);
                }
              }}
              placeholder="Filter entities or jump..."
              aria-label="Filter entities by name or path"
            />
            {searchOpen && entityQuery.trim().length > 0 && (
              <div className="proto-search-popover" role="listbox" aria-label="Quick-jump entity matches">
                {groupedPicker.quickJump.length === 0 ? (
                  <div className="proto-search-empty mono c-muted">
                    No matching entities in repository
                  </div>
                ) : (
                  <>
                    <div className="proto-search-meta mono c-muted">
                      Top {groupedPicker.quickJump.length} of {groupedPicker.totalMatches} matches (Enter to open)
                    </div>
                    {groupedPicker.quickJump.map((entity) => (
                      <button
                        key={entity.id}
                        type="button"
                        className="proto-search-option"
                        onClick={() => startFromEntity(entity.id)}
                        title={`${entity.name} — ${entity.file_path}:${entity.line_number}`}
                      >
                        <span className="tag-type">{entity.entity_type}</span>
                        <div className="proto-option-copy">
                          <span className="truncate-cell mono">{entity.name}</span>
                          <span className="truncate-cell mono c-muted proto-option-path">
                            {entity.file_path}:{entity.line_number}
                          </span>
                        </div>
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>

          <label htmlFor="graph-entity-select" className="sr-only">
            Browse repository entities
          </label>
          <select
            id="graph-entity-select"
            className="select-input proto-entity-select"
            value={selectedEntity?.id ?? ""}
            onChange={(e) => startFromEntity(e.target.value)}
            aria-label="Browse all repository entities"
          >
            <option value="">
              -- Select an entity ({groupedPicker.totalMatches} matching) --
            </option>
            {groupedPicker.files.length > 0 && (
              <optgroup label={`Files (${groupedPicker.files.length})`}>
                {groupedPicker.files.map((entity) => (
                  <option key={entity.id} value={entity.id}>
                    {entity.file_path} · {entity.name} (FILE · L{entity.line_number})
                  </option>
                ))}
              </optgroup>
            )}
            {groupedPicker.classes.length > 0 && (
              <optgroup label={`Classes (${groupedPicker.classes.length})`}>
                {groupedPicker.classes.map((entity) => (
                  <option key={entity.id} value={entity.id}>
                    {entity.file_path} · {entity.name} (CLASS · L{entity.line_number})
                  </option>
                ))}
              </optgroup>
            )}
            {groupedPicker.functions.length > 0 && (
              <optgroup label={`Functions (${groupedPicker.functions.length})`}>
                {groupedPicker.functions.map((entity) => (
                  <option key={entity.id} value={entity.id}>
                    {entity.file_path} · {entity.name} (FUNCTION · L{entity.line_number})
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>

        {/* Relationship Filters */}
        <div className="proto-toolbar-group" role="group" aria-label="Relationship type filters">
          {ALL_RELATIONSHIP_TYPES.map((type) => {
            const enabled = activeTypes.has(type);
            return (
              <button
                key={type}
                type="button"
                aria-pressed={enabled}
                className={enabled ? `filter-pill on-${type}` : "filter-pill"}
                onClick={() => toggleRelationType(type)}
              >
                {type}
              </button>
            );
          })}
          <button
            type="button"
            className="proto-pill"
            onClick={() =>
              applyRelationshipPreset(
                new Set<RelationshipType>(["IMPORTS", "CALLS", "INSTANTIATES"]),
                false,
              )
            }
            title="Hide structural CONTAINS edges"
          >
            Dep Only
          </button>
          {activeTypes.size < ALL_RELATIONSHIP_TYPES.length && (
            <button
              type="button"
              className="proto-pill"
              onClick={() =>
                applyRelationshipPreset(new Set<RelationshipType>(ALL_RELATIONSHIP_TYPES), true)
              }
              title="Enable all 4 relationship types"
            >
              All Types
            </button>
          )}
        </div>

        {/* Layout, Scope, Zoom & Workspace Controls */}
        <div className="proto-toolbar-group">
          <div className="zoom-group" role="group" aria-label="Neighborhood depth">
            <button
              type="button"
              className={!fullGraphOverride && initialHops === 1 ? "filter-pill on-CALLS" : "filter-pill"}
              aria-pressed={!fullGraphOverride && initialHops === 1}
              onClick={() => {
                setInitialHops(1);
                setFullGraphOverride(false);
                if (rootId) startFromEntity(rootId, 1);
              }}
            >
              1-hop
            </button>
            <button
              type="button"
              className={!fullGraphOverride && initialHops === 2 ? "filter-pill on-CALLS" : "filter-pill"}
              aria-pressed={!fullGraphOverride && initialHops === 2}
              onClick={() => {
                setInitialHops(2);
                setFullGraphOverride(false);
                if (rootId) startFromEntity(rootId, 2);
              }}
            >
              2-hop
            </button>
            <button
              type="button"
              className={fullGraphOverride ? "filter-pill on-IMPORTS" : "filter-pill"}
              aria-pressed={fullGraphOverride}
              onClick={() => {
                setFullGraphOverride(true);
                setLayoutRequest((prev) => ({
                  mode: "full",
                  randomizeFcose: true,
                  seq: prev.seq + 1,
                }));
              }}
              title={`Render all ${entities.length} entities`}
            >
              Full ({entities.length})
            </button>
          </div>

          <select
            className="select-input proto-select"
            value={layoutEngine}
            onChange={(e) => {
              const nextEngine = e.target.value as LayoutEngine;
              setLayoutEngine(nextEngine);
              setLayoutRequest((prev) => ({
                mode: "full",
                randomizeFcose: nextEngine === "fcose",
                seq: prev.seq + 1,
              }));
            }}
            aria-label="Layout algorithm"
          >
            <option value="elk">ELK Layered</option>
            <option value="fcose">fCoSE Force</option>
          </select>

          {layoutEngine === "elk" && (
            <select
              className="select-input proto-select"
              value={elkDirection}
              onChange={(e) => {
                setElkDirection(e.target.value as ElkDirection);
                setLayoutRequest((prev) => ({
                  mode: "full",
                  seq: prev.seq + 1,
                }));
              }}
              aria-label="ELK layout direction"
            >
              <option value="RIGHT">Left-Right</option>
              <option value="DOWN">Top-Down</option>
            </select>
          )}

          <button
            type="button"
            className="btn-secondary proto-btn"
            onClick={() =>
              setLayoutRequest((prev) => ({
                mode: "full",
                randomizeFcose: false,
                seq: prev.seq + 1,
              }))
            }
            title="Re-run current layout"
          >
            Relayout
          </button>

          <button type="button" className="icon-btn" onClick={() => zoomBy(0.84)} aria-label="Zoom out" title="Zoom out">
            -
          </button>
          <span className="mono c-muted proto-zoom-readout tabular-nums">{zoomPercent}%</span>
          <button type="button" className="icon-btn" onClick={() => zoomBy(1.19)} aria-label="Zoom in" title="Zoom in">
            +
          </button>
          <button type="button" className="btn-secondary proto-btn" onClick={fitCanvas}>
            Fit
          </button>
          <button
            type="button"
            className={showMinimap ? "proto-pill active" : "proto-pill"}
            onClick={() => setShowMinimap((m) => !m)}
          >
            Map
          </button>
          <button
            type="button"
            className={inspectorOpen ? "proto-pill active" : "proto-pill"}
            onClick={() => setInspectorOpen((o) => !o)}
          >
            Inspector
          </button>
          <button
            type="button"
            className={focusMode ? "btn-primary proto-btn" : "btn-secondary proto-btn"}
            onClick={() => onToggleFocusMode()}
          >
            {focusMode ? "Exit Focus (Esc)" : "Full Canvas"}
          </button>
        </div>
      </div>

      {/* Main Canvas + Collapsible Inspector Drawer */}
      <div className="proto-body">
        <div className="proto-canvas-col">
          <section
            className="proto-canvas-stage"
            data-layout={layoutEngine}
            data-elk-direction={elkDirection}
            data-layout-status={lastLayoutStatus}
            data-layout-ms={lastLayoutMs ?? ""}
            data-rendered-nodes={visibleEntities.length}
            data-rendered-edges={visibleRelationships.length}
            data-cycle-edges={cycleKeys.size}
          >
            <div ref={containerRef} className="proto-cy-mount" aria-label="Interactive dependency graph" />

            {/* Telemetry HUD */}
            {visibleEntities.length > 0 && (
              <div className="proto-hud-top-left mono tabular-nums">
                <span>
                  {visibleEntities.length} / {entities.length} nodes
                </span>
                <span>·</span>
                <span>
                  {visibleRelationships.length} / {relationships.length} edges
                </span>
                <span>·</span>
                <span className={layoutEngine === "elk" ? "c-primary" : "c-secondary"}>
                  {layoutEngine === "elk" ? `ELK (${elkDirection})` : "fCoSE"}
                  {lastLayoutMs !== null ? ` ${lastLayoutMs}ms` : ""}
                </span>
                {cycleKeys.size > 0 && (
                  <>
                    <span>·</span>
                    <button
                      type="button"
                      className={showCycles ? "proto-cycle-pill active" : "proto-cycle-pill"}
                      onClick={() => setShowCycles((s) => !s)}
                    >
                      {cycleKeys.size} cycle edge{cycleKeys.size === 1 ? "" : "s"}
                    </button>
                  </>
                )}
              </div>
            )}

            {/* Empty Selection Prompt */}
            {!selectedEntity && !fullGraphOverride && (
              <div className="proto-empty-canvas" role="region" aria-label="Select entity to explore">
                {entities.length === 0 ? (
                  <>
                    <h2 className="headline-md">No Python entities extracted</h2>
                    <p className="subcopy">
                      No <code className="inline-code">FILE</code>, <code className="inline-code">CLASS</code>, or{" "}
                      <code className="inline-code">FUNCTION</code> entities were found in{" "}
                      <span className="mono c-text">{repoDisplayName(analysis.repository_path)}</span>.
                    </p>
                  </>
                ) : (
                  <>
                    <h2 className="headline-md">Select an entity to explore its neighbourhood</h2>
                    <p className="subcopy">
                      Browse all {entities.length.toLocaleString()} entities in{" "}
                      <span className="mono c-text">{repoDisplayName(analysis.repository_path)}</span>{" "}
                      using the entity selector or search bar above, or start from a connected hub:
                    </p>
                    {suggestedRoots.length > 0 && (
                      <div className="proto-starter-grid">
                        {suggestedRoots.map((entity) => (
                          <button
                            key={entity.id}
                            type="button"
                            className="proto-starter-chip"
                            onClick={() => startFromEntity(entity.id)}
                          >
                            <span className={entityBadgeClass(entity.entity_type)}>
                              {entity.entity_type.toUpperCase()}
                            </span>
                            <span className="mono c-text">{entity.name}</span>
                            <span className="mono c-muted proto-option-path">{shortFileLoc(entity)}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* Filtered-out Explanation Banner */}
            {filteredOutRelNotice && (
              <div className="proto-filter-banner" role="status">
                <span className="mono">{filteredOutRelNotice.message}</span>
                {filteredOutRelNotice.hasHiddenTypes && (
                  <button
                    type="button"
                    className="btn-secondary proto-btn"
                    onClick={() =>
                      applyRelationshipPreset(new Set<RelationshipType>(ALL_RELATIONSHIP_TYPES), true)
                    }
                  >
                    Show All Types
                  </button>
                )}
              </div>
            )}

            {/* Contextual Node / Edge Hover Tooltip */}
            {hoverTooltip && (
              <div
                className="proto-hover-tooltip mono"
                style={{
                  left: Math.max(
                    12,
                    Math.min(
                      hoverTooltip.x + 14,
                      (containerRef.current?.clientWidth ?? 700) - 356,
                    ),
                  ),
                  top: Math.max(
                    48,
                    Math.min(
                      hoverTooltip.y + 14,
                      (containerRef.current?.clientHeight ?? 520) - 110,
                    ),
                  ),
                }}
                role="status"
              >
                {hoverTooltip.kind === "node" ? (
                  <>
                    <div className="proto-tooltip-head">
                      <span className={entityBadgeClass(hoverTooltip.entity.entity_type)}>
                        {hoverTooltip.entity.entity_type.toUpperCase()}
                      </span>
                      <strong className="c-text">{hoverTooltip.entity.name}</strong>
                    </div>
                    <div className="c-muted">
                      {hoverTooltip.entity.file_path}:{hoverTooltip.entity.line_number}
                    </div>
                    {hoverTooltip.hiddenCount > 0 && (
                      <div className="c-primary">
                        +{hoverTooltip.hiddenCount} hidden neighbor{hoverTooltip.hiddenCount === 1 ? "" : "s"} (double-click to expand)
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <div className="proto-tooltip-head">
                      <span className={relTextClass(hoverTooltip.relType)}>{hoverTooltip.relType}</span>
                      {hoverTooltip.isCycle && <span className="badge-warning">CYCLE</span>}
                    </div>
                    <div className="c-text">
                      {hoverTooltip.sourceName} → {hoverTooltip.targetName}
                    </div>
                  </>
                )}
              </div>
            )}

            {showMinimap && visibleEntities.length > 0 && (
              <div className="proto-minimap-card">
                <div className="proto-minimap-title mono">OVERVIEW</div>
                <canvas
                  ref={minimapRef}
                  width={176}
                  height={114}
                  className="proto-minimap-canvas"
                  onClick={handleMinimapClick}
                  title="Click to pan viewport"
                />
              </div>
            )}
          </section>

          {/* Restored Complete Graph Legend Footer */}
          <div className="graph-legend">
            <div className="legend-group">
              <span className="c-muted" style={{ fontWeight: 500 }}>Nodes:</span>
              <span className="legend-chip"><span className="shape-file" />FILE</span>
              <span className="legend-chip c-secondary"><span className="shape-class" />CLASS</span>
              <span className="legend-chip c-primary"><span className="shape-fn" />FUNCTION</span>
            </div>

            <div className="legend-group mono">
              <span className="c-muted" style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                <span style={{ width: "16px", borderTop: "2px solid var(--on-surface-variant)", display: "inline-block" }} />
                CONTAINS
              </span>
              <span className="c-secondary" style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                <span style={{ width: "16px", borderTop: "2px dashed var(--secondary)", display: "inline-block" }} />
                IMPORTS
              </span>
              <span className="c-primary" style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                <span style={{ width: "16px", borderTop: "2px solid var(--primary)", display: "inline-block" }} />
                CALLS
              </span>
              <span className="c-success" style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                <span style={{ width: "16px", borderTop: "2px dotted var(--success)", display: "inline-block" }} />
                INSTANTIATES
              </span>
              <span className="c-warning" style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                <span style={{ width: "16px", borderTop: "2px dashed var(--warning)", display: "inline-block" }} />
                CYCLE
              </span>
            </div>
          </div>
        </div>

        {inspectorOpen && (
          <aside className="proto-inspector" aria-label="Selected entity inspector">
            {!selectedEntity ? (
              <div className="proto-inspector-empty">
                Select an entity from the toolbar or repository starter chips to inspect its incoming and outgoing relationships.
              </div>
            ) : (
              <>
                <div className="proto-inspector-head">
                  <div className="proto-inspector-ident">
                    <div className={entityBadgeClass(selectedEntity.entity_type)}>
                      {selectedEntity.entity_type.toUpperCase()}
                    </div>
                    <h2 className="proto-entity-title mono" title={selectedEntity.name}>
                      {selectedEntity.name}
                    </h2>
                    <div className="proto-entity-loc mono" title={`${selectedEntity.file_path}:${selectedEntity.line_number}`}>
                      {selectedEntity.file_path}:{selectedEntity.line_number}
                    </div>
                  </div>
                  {cycleNodeIds.has(selectedEntity.id) && (
                    <span className="badge-warning mono">CYCLE</span>
                  )}
                </div>

                <div className="proto-action-grid">
                  <button
                    type="button"
                    className="btn-secondary proto-btn"
                    onClick={() => startFromEntity(selectedEntity.id)}
                    title="Center graph neighbourhood on this entity"
                  >
                    Set Root
                  </button>
                  <button
                    type="button"
                    className="btn-secondary proto-btn"
                    onClick={() => expandNodeNeighbors(selectedEntity.id)}
                    disabled={hiddenNeighborsOfSelected === 0}
                    title={
                      hiddenNeighborsOfSelected > DEFAULT_EXPAND_LIMIT
                        ? `Adds next ${DEFAULT_EXPAND_LIMIT} of ${hiddenNeighborsOfSelected} hidden neighbors`
                        : "Expand hidden neighbors"
                    }
                  >
                    {hiddenNeighborsOfSelected > DEFAULT_EXPAND_LIMIT
                      ? `Expand +${DEFAULT_EXPAND_LIMIT} (${hiddenNeighborsOfSelected} hidden)`
                      : `Expand (+${hiddenNeighborsOfSelected})`}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary proto-btn"
                    onClick={() => handleCollapseNode(selectedEntity.id)}
                    disabled={collapsibleCountOfSelected === 0}
                    title={
                      collapsibleCountOfSelected > 0
                        ? `Collapse ${collapsibleCountOfSelected} branch-exclusive node(s)`
                        : "No exclusively owned expanded branch to collapse"
                    }
                  >
                    Collapse ({collapsibleCountOfSelected})
                  </button>
                  <button
                    type="button"
                    className={isSelectedPinned ? "proto-pill active proto-btn" : "btn-secondary proto-btn"}
                    onClick={() =>
                      setExploration((prev) => togglePinnedNode(selectedEntity.id, prev))
                    }
                    title="Pinned nodes survive branch collapse and filter pruning"
                  >
                    {isSelectedPinned ? "Pinned" : "Pin Node"}
                  </button>
                  <button
                    type="button"
                    className="btn-primary proto-btn proto-span-2"
                    onClick={() => onInspectImpact(selectedEntity.id)}
                  >
                    Inspect Impact for {shortEntityLabel(selectedEntity)} →
                  </button>
                </div>

                {/* Directed Dependency Path Explorer */}
                <div className="proto-section">
                  <div className="proto-section-title">PATH TO TARGET</div>
                  <div className="proto-path-box">
                    <input
                      type="search"
                      className="text-input proto-search-input"
                      value={pathQuery}
                      onFocus={() => {
                        if (pathQuery.trim().length > 0 && !pathTargetId) {
                          setPathDropdownOpen(true);
                        }
                      }}
                      onChange={(e) => {
                        const val = e.target.value;
                        setPathQuery(val);
                        setPathDropdownOpen(val.trim().length > 0);
                      }}
                      placeholder="Find target entity..."
                      aria-label="Target entity for path highlight"
                    />
                    {pathTargetMatches.length > 0 && (
                      <div className="proto-inline-results" role="listbox" aria-label="Target entity matches">
                        {pathTargetMatches.map((candidate) => (
                          <button
                            key={candidate.id}
                            type="button"
                            className="proto-search-option"
                            onClick={() => {
                              setPathQuery(`${candidate.name} (${shortFileLoc(candidate)})`);
                              setPathDropdownOpen(false);
                              handleHighlightPath(candidate.id);
                            }}
                            title={`${candidate.name} — ${candidate.file_path}:${candidate.line_number}`}
                          >
                            <span className="tag-type">{candidate.entity_type}</span>
                            <div className="proto-option-copy">
                              <span className="truncate-cell mono">{candidate.name}</span>
                              <span className="truncate-cell mono c-muted proto-option-path">
                                {shortFileLoc(candidate)}
                              </span>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                    {activePath && (
                      <div className="proto-path-result">
                        {activePath.found ? (
                          <>
                            <div className="proto-path-summary">
                              <span className="c-warning mono">
                                {activePath.steps.length} hop{activePath.steps.length === 1 ? "" : "s"}
                              </span>
                              <button
                                type="button"
                                className="btn-ghost proto-clear-btn"
                                onClick={clearActivePath}
                              >
                                Clear Path
                              </button>
                            </div>
                            <ol className="proto-path-steps">
                              {activePath.steps.map((step, idx) => (
                                <li key={`${step.fromId}-${step.toId}-${idx}`} className="mono">
                                  <span>{entityMap.get(step.fromId)?.name ?? step.fromId}</span>
                                  <span className="c-primary"> -[{step.relationshipType}]-&gt; </span>
                                  <span>{entityMap.get(step.toId)?.name ?? step.toId}</span>
                                </li>
                              ))}
                            </ol>
                          </>
                        ) : (
                          <div className="proto-path-summary">
                            <span className="c-muted mono">
                              No directed path from {selectedEntity.name} to{" "}
                              {entityMap.get(pathTargetId)?.name ?? "target"} under active filters.
                            </span>
                            <button
                              type="button"
                              className="btn-ghost proto-clear-btn"
                              onClick={clearActivePath}
                            >
                              Clear
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Filter status note for Inspector */}
                {hiddenFilteredInspectorCount > 0 && (
                  <div className="proto-filter-note mono">
                    <span>{hiddenFilteredInspectorCount} filtered out</span>
                    <button
                      type="button"
                      className="btn-ghost proto-clear-btn"
                      onClick={() => setIncludeFilteredInInspector((v) => !v)}
                    >
                      {includeFilteredInInspector ? "Hide filtered" : "Show filtered"}
                    </button>
                  </div>
                )}

                {/* Incoming Relationships: click navigates into neighbor's neighbourhood (old workflow); +pin keeps current graph */}
                <div className="proto-section">
                  <div className="proto-section-head">
                    <div className="proto-section-title">
                      INCOMING ({incomingForSelected.length})
                    </div>
                    {incomingForSelected.length > incomingLimit && (
                      <span className="mono c-muted proto-count-meta">
                        Showing {incomingLimit} of {incomingForSelected.length}
                      </span>
                    )}
                  </div>
                  <div className="proto-rel-list">
                    {incomingForSelected.length === 0 ? (
                      <div className="c-muted mono">No incoming edges match active filters.</div>
                    ) : (
                      incomingForSelected.slice(0, incomingLimit).map((rel) => {
                        const src = entityMap.get(rel.source_id);
                        if (!src) return null;
                        const isRelEnabled = activeTypes.has(rel.relationship_type as RelationshipType);
                        const onCanvas = effectiveVisibleIds.has(src.id);
                        return (
                          <div key={`in-${edgeKey(rel)}`} className="proto-rel-row">
                            <button
                              type="button"
                              className={isRelEnabled ? "proto-rel-item" : "proto-rel-item filtered-out"}
                              title={`Explore ${src.name} (${src.file_path}:${src.line_number})`}
                              onClick={() => startFromEntity(src.id)}
                            >
                              <span className={`mono ${relTextClass(rel.relationship_type)}`}>
                                {rel.relationship_type}
                              </span>
                              <span className="truncate-cell mono">{src.name}</span>
                              {!isRelEnabled && <span className="c-muted mono">filtered</span>}
                            </button>
                            {!onCanvas && !fullGraphOverride && (
                              <button
                                type="button"
                                className="proto-mini-add mono"
                                title={`Pin ${src.name} onto current canvas`}
                                onClick={() => {
                                  setExploration((prev) => togglePinnedNode(src.id, prev, true));
                                  setLayoutRequest((prev) => ({
                                    mode: "incremental",
                                    seedAnchorId: selectedEntity.id,
                                    seq: prev.seq + 1,
                                  }));
                                  onSelectEntity(src.id);
                                }}
                              >
                                +
                              </button>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                  {incomingForSelected.length > incomingLimit && (
                    <div className="proto-show-more-row">
                      <button
                        type="button"
                        className="btn-secondary proto-btn"
                        onClick={() => setIncomingLimit((n) => n + INSPECTOR_PAGE_SIZE)}
                      >
                        Show {Math.min(INSPECTOR_PAGE_SIZE, incomingForSelected.length - incomingLimit)} more
                      </button>
                      <button
                        type="button"
                        className="btn-ghost proto-clear-btn"
                        onClick={() => setIncomingLimit(incomingForSelected.length)}
                      >
                        Show all ({incomingForSelected.length})
                      </button>
                    </div>
                  )}
                </div>

                {/* Outgoing Relationships */}
                <div className="proto-section">
                  <div className="proto-section-head">
                    <div className="proto-section-title">
                      OUTGOING ({outgoingForSelected.length})
                    </div>
                    {outgoingForSelected.length > outgoingLimit && (
                      <span className="mono c-muted proto-count-meta">
                        Showing {outgoingLimit} of {outgoingForSelected.length}
                      </span>
                    )}
                  </div>
                  <div className="proto-rel-list">
                    {outgoingForSelected.length === 0 ? (
                      <div className="c-muted mono">No outgoing edges match active filters.</div>
                    ) : (
                      outgoingForSelected.slice(0, outgoingLimit).map((rel) => {
                        const tgt = entityMap.get(rel.target_id);
                        if (!tgt) return null;
                        const isRelEnabled = activeTypes.has(rel.relationship_type as RelationshipType);
                        const onCanvas = effectiveVisibleIds.has(tgt.id);
                        return (
                          <div key={`out-${edgeKey(rel)}`} className="proto-rel-row">
                            <button
                              type="button"
                              className={isRelEnabled ? "proto-rel-item" : "proto-rel-item filtered-out"}
                              title={`Explore ${tgt.name} (${tgt.file_path}:${tgt.line_number})`}
                              onClick={() => startFromEntity(tgt.id)}
                            >
                              <span className={`mono ${relTextClass(rel.relationship_type)}`}>
                                {rel.relationship_type}
                              </span>
                              <span className="truncate-cell mono">{tgt.name}</span>
                              {!isRelEnabled && <span className="c-muted mono">filtered</span>}
                            </button>
                            {!onCanvas && !fullGraphOverride && (
                              <button
                                type="button"
                                className="proto-mini-add mono"
                                title={`Pin ${tgt.name} onto current canvas`}
                                onClick={() => {
                                  setExploration((prev) => togglePinnedNode(tgt.id, prev, true));
                                  setLayoutRequest((prev) => ({
                                    mode: "incremental",
                                    seedAnchorId: selectedEntity.id,
                                    seq: prev.seq + 1,
                                  }));
                                  onSelectEntity(tgt.id);
                                }}
                              >
                                +
                              </button>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                  {outgoingForSelected.length > outgoingLimit && (
                    <div className="proto-show-more-row">
                      <button
                        type="button"
                        className="btn-secondary proto-btn"
                        onClick={() => setOutgoingLimit((n) => n + INSPECTOR_PAGE_SIZE)}
                      >
                        Show {Math.min(INSPECTOR_PAGE_SIZE, outgoingForSelected.length - outgoingLimit)} more
                      </button>
                      <button
                        type="button"
                        className="btn-ghost proto-clear-btn"
                        onClick={() => setOutgoingLimit(outgoingForSelected.length)}
                      >
                        Show all ({outgoingForSelected.length})
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </aside>
        )}
      </div>
    </main>
  );
}

export default GraphPrototypeView;
