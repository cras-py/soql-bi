import type { DatasetSummary, NodePosition, Relationship } from "./ipc";

export interface NodeSize {
  width: number;
  height: number;
}

export interface NodeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ViewportTransform {
  x: number;
  y: number;
  zoom: number;
}

export interface EdgeGeometry {
  pathD: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  midX: number;
  midY: number;
  startSide: "left" | "right";
  endSide: "left" | "right";
  fromLabelX: number;
  fromLabelY: number;
  toLabelX: number;
  toLabelY: number;
}

export const NODE_WIDTH = 280;
export const NODE_HEADER_HEIGHT = 56;
export const COLUMN_ROW_HEIGHT = 26;
export const MAX_VISIBLE_COLUMNS = 10;
export const MEASURE_ROW_HEIGHT = 24;
export const MEASURE_SECTION_HEADER_HEIGHT = 22;
export const MIN_ZOOM = 0.3;
export const MAX_ZOOM = 2.0;
export const DEFAULT_FIT_PADDING = 48;

const ORIGIN_X = 48;
const ORIGIN_Y = 48;
const HORIZONTAL_GAP = 120;
const VERTICAL_GAP = 40;
const COMPONENT_GAP = 64;
const ISOLATED_GRID_COLUMNS = 4;

export interface EstimateNodeSizeOptions {
  measureCount?: number;
  collapsed?: boolean;
  extraRowCount?: number;
}

export function estimateNodeSize(
  dataset: DatasetSummary,
  options: EstimateNodeSizeOptions = {},
): NodeSize {
  const { measureCount = 0, collapsed = false, extraRowCount = 0 } = options;
  if (collapsed) {
    return { width: NODE_WIDTH, height: NODE_HEADER_HEIGHT };
  }
  const totalColumnRows = Math.max(1, dataset.columns.length + extraRowCount);
  const visibleRows = Math.min(totalColumnRows, MAX_VISIBLE_COLUMNS);
  const columnsHeight = visibleRows * COLUMN_ROW_HEIGHT + 8;
  const measuresHeight =
    measureCount > 0
      ? MEASURE_SECTION_HEADER_HEIGHT +
        Math.min(measureCount, 6) * MEASURE_ROW_HEIGHT +
        8
      : 0;
  return {
    width: NODE_WIDTH,
    height: NODE_HEADER_HEIGHT + columnsHeight + measuresHeight,
  };
}

function compareDatasets(a: DatasetSummary, b: DatasetSummary): number {
  const nameCmp = a.name.localeCompare(b.name, undefined, {
    sensitivity: "base",
  });
  if (nameCmp !== 0) return nameCmp;
  return a.id.localeCompare(b.id);
}

function isValidPosition(pos: NodePosition | undefined): pos is NodePosition {
  return (
    pos !== undefined && Number.isFinite(pos.x) && Number.isFinite(pos.y)
  );
}

export function autoArrangeNodes(
  datasets: DatasetSummary[],
  relationships: Relationship[],
  sizesById: Record<string, NodeSize> = {},
): Record<string, NodePosition> {
  if (datasets.length === 0) return {};

  const sortedDatasets = [...datasets].sort(compareDatasets);
  const dsById = new Map(sortedDatasets.map((d) => [d.id, d]));
  const sizeFor = (id: string): NodeSize => {
    const explicit = sizesById[id];
    if (explicit) return explicit;
    const ds = dsById.get(id);
    return ds ? estimateNodeSize(ds) : { width: NODE_WIDTH, height: 180 };
  };

  // Deduplicate and canonicalize valid inter-table edges so relationship order never affects layout.
  const validRels = relationships
    .filter(
      (r) =>
        r.fromDatasetId !== r.toDatasetId &&
        dsById.has(r.fromDatasetId) &&
        dsById.has(r.toDatasetId),
    )
    .sort((a, b) => {
      const f = a.fromDatasetId.localeCompare(b.fromDatasetId);
      if (f !== 0) return f;
      const t = a.toDatasetId.localeCompare(b.toDatasetId);
      if (t !== 0) return t;
      return a.id.localeCompare(b.id);
    });

  const undirectedAdj = new Map<string, Set<string>>();
  const directedOut = new Map<string, Set<string>>();
  const directedIn = new Map<string, Set<string>>();
  for (const ds of sortedDatasets) {
    undirectedAdj.set(ds.id, new Set());
    directedOut.set(ds.id, new Set());
    directedIn.set(ds.id, new Set());
  }
  for (const rel of validRels) {
    undirectedAdj.get(rel.fromDatasetId)!.add(rel.toDatasetId);
    undirectedAdj.get(rel.toDatasetId)!.add(rel.fromDatasetId);
    directedOut.get(rel.fromDatasetId)!.add(rel.toDatasetId);
    directedIn.get(rel.toDatasetId)!.add(rel.fromDatasetId);
  }

  // Partition into connected components.
  const visited = new Set<string>();
  const connectedComponents: string[][] = [];
  const isolatedIds: string[] = [];

  for (const ds of sortedDatasets) {
    if (visited.has(ds.id)) continue;
    const comp: string[] = [];
    const queue = [ds.id];
    visited.add(ds.id);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      comp.push(cur);
      const neighbors = [...(undirectedAdj.get(cur) ?? [])].sort((a, b) =>
        compareDatasets(dsById.get(a)!, dsById.get(b)!),
      );
      for (const next of neighbors) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    comp.sort((a, b) => compareDatasets(dsById.get(a)!, dsById.get(b)!));
    if (comp.length === 1) {
      isolatedIds.push(comp[0]);
    } else {
      connectedComponents.push(comp);
    }
  }

  // Larger connected components first; tie-break by first dataset name.
  connectedComponents.sort((a, b) => {
    if (b.length !== a.length) return b.length - a.length;
    return compareDatasets(dsById.get(a[0])!, dsById.get(b[0])!);
  });

  const positions: Record<string, NodePosition> = {};
  let cursorY = ORIGIN_Y;

  for (const comp of connectedComponents) {
    const compSet = new Set(comp);
    const layerById = new Map<string, number>();
    const inDeg = new Map<string, number>();
    for (const id of comp) {
      let count = 0;
      for (const parent of directedIn.get(id) ?? []) {
        if (compSet.has(parent)) count++;
      }
      inDeg.set(id, count);
    }

    // Kahn topological longest-path layering from root (1-side) tables left-to-right.
    const roots = comp.filter((id) => (inDeg.get(id) ?? 0) === 0);
    const queue: string[] = [...roots];
    for (const r of roots) {
      layerById.set(r, 0);
    }

    const remainingInDeg = new Map(inDeg);
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      const curLayer = layerById.get(cur) ?? 0;
      const children = [...(directedOut.get(cur) ?? [])]
        .filter((c) => compSet.has(c))
        .sort((a, b) => compareDatasets(dsById.get(a)!, dsById.get(b)!));
      for (const child of children) {
        const nextLayer = Math.max(layerById.get(child) ?? 0, curLayer + 1);
        layerById.set(child, nextLayer);
        const deg = (remainingInDeg.get(child) ?? 1) - 1;
        remainingInDeg.set(child, deg);
        if (deg === 0) {
          queue.push(child);
        }
      }
    }

    // Fallback for any nodes in a cycle (e.g. legacy/hand-edited workbook JSON):
    // place unresolved cycle members in layer 0 so layout remains total and deterministic.
    for (const id of comp) {
      if (!layerById.has(id)) {
        layerById.set(id, 0);
      }
    }

    // Group nodes by layer.
    const maxLayer = Math.max(...comp.map((id) => layerById.get(id) ?? 0));
    const layers: string[][] = Array.from({ length: maxLayer + 1 }, () => []);
    for (const id of comp) {
      layers[layerById.get(id) ?? 0].push(id);
    }

    // Order within each layer using parent barycenter to minimize edge crossings.
    const rowIndexById = new Map<string, number>();
    for (let layerIdx = 0; layerIdx < layers.length; layerIdx++) {
      const layer = layers[layerIdx];
      layer.sort((a, b) => {
        if (layerIdx > 0) {
          const avgParent = (id: string): number => {
            const parents = [...(directedIn.get(id) ?? [])].filter((p) =>
              rowIndexById.has(p),
            );
            if (parents.length === 0) return Number.POSITIVE_INFINITY;
            const sum = parents.reduce(
              (acc, p) => acc + (rowIndexById.get(p) ?? 0),
              0,
            );
            return sum / parents.length;
          };
          const pa = avgParent(a);
          const pb = avgParent(b);
          if (pa !== pb) return pa - pb;
        }
        return compareDatasets(dsById.get(a)!, dsById.get(b)!);
      });
      layer.forEach((id, idx) => rowIndexById.set(id, idx));
    }

    // Place layers left-to-right; compute tallest column height for vertical centering.
    const layerHeights = layers.map((layer) =>
      layer.reduce(
        (acc, id, idx) => acc + sizeFor(id).height + (idx > 0 ? VERTICAL_GAP : 0),
        0,
      ),
    );
    const componentHeight = Math.max(...layerHeights, 0);

    let cursorX = ORIGIN_X;
    for (let layerIdx = 0; layerIdx < layers.length; layerIdx++) {
      const layer = layers[layerIdx];
      const colWidth = Math.max(...layer.map((id) => sizeFor(id).width), NODE_WIDTH);
      let y = cursorY + Math.round((componentHeight - layerHeights[layerIdx]) / 2);
      for (const id of layer) {
        positions[id] = { x: Math.round(cursorX), y: Math.round(y) };
        y += sizeFor(id).height + VERTICAL_GAP;
      }
      cursorX += colWidth + HORIZONTAL_GAP;
    }

    cursorY += componentHeight + COMPONENT_GAP;
  }

  // Place isolated tables in a clean non-overlapping grid.
  if (isolatedIds.length > 0) {
    const colCount = Math.min(ISOLATED_GRID_COLUMNS, isolatedIds.length);
    for (let rowStart = 0; rowStart < isolatedIds.length; rowStart += colCount) {
      const rowIds = isolatedIds.slice(rowStart, rowStart + colCount);
      let cursorX = ORIGIN_X;
      let rowMaxHeight = 0;
      for (const id of rowIds) {
        const size = sizeFor(id);
        positions[id] = { x: Math.round(cursorX), y: Math.round(cursorY) };
        cursorX += size.width + HORIZONTAL_GAP * 0.65;
        rowMaxHeight = Math.max(rowMaxHeight, size.height);
      }
      cursorY += rowMaxHeight + VERTICAL_GAP;
    }
  }

  return positions;
}

export function resolveNodePositions(
  datasets: DatasetSummary[],
  relationships: Relationship[],
  persistedLayout?: Record<string, NodePosition> | null,
  sizesById: Record<string, NodeSize> = {},
): Record<string, NodePosition> {
  if (datasets.length === 0) return {};

  const persisted = persistedLayout ?? {};
  const resolved: Record<string, NodePosition> = {};
  const missingDatasets: DatasetSummary[] = [];

  for (const ds of datasets) {
    const saved = persisted[ds.id];
    if (isValidPosition(saved)) {
      resolved[ds.id] = { x: saved.x, y: saved.y };
    } else {
      missingDatasets.push(ds);
    }
  }

  if (missingDatasets.length === 0) {
    return resolved;
  }

  // Legacy Workbooks or fresh models with zero saved positions: arrange entire graph cleanly.
  if (Object.keys(resolved).length === 0) {
    return autoArrangeNodes(datasets, relationships, sizesById);
  }

  // Place only newly added tables below all existing positioned cards without overlap.
  let maxBottom = ORIGIN_Y;
  for (const ds of datasets) {
    const pos = resolved[ds.id];
    if (!pos) continue;
    const size = sizesById[ds.id] ?? estimateNodeSize(ds);
    maxBottom = Math.max(maxBottom, pos.y + size.height);
  }

  const missingArranged = autoArrangeNodes(
    missingDatasets,
    relationships,
    sizesById,
  );
  const offsetY = Math.round(maxBottom + COMPONENT_GAP - ORIGIN_Y);
  for (const ds of missingDatasets) {
    const pos = missingArranged[ds.id];
    if (pos) {
      resolved[ds.id] = { x: pos.x, y: pos.y + offsetY };
    }
  }

  return resolved;
}

export function computeFitToView(
  rects: NodeRect[],
  viewportWidth: number,
  viewportHeight: number,
  padding = DEFAULT_FIT_PADDING,
): ViewportTransform {
  if (rects.length === 0 || viewportWidth <= 0 || viewportHeight <= 0) {
    return { x: 0, y: 0, zoom: 1 };
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }

  const contentWidth = Math.max(1, maxX - minX);
  const contentHeight = Math.max(1, maxY - minY);
  const availWidth = Math.max(1, viewportWidth - padding * 2);
  const availHeight = Math.max(1, viewportHeight - padding * 2);

  const rawZoom = Math.min(availWidth / contentWidth, availHeight / contentHeight);
  const zoom = Math.max(MIN_ZOOM, Math.min(1, Number(rawZoom.toFixed(4))));

  const scaledWidth = contentWidth * zoom;
  const scaledHeight = contentHeight * zoom;
  const x = Math.round((viewportWidth - scaledWidth) / 2 - minX * zoom);
  const y = Math.round((viewportHeight - scaledHeight) / 2 - minY * zoom);

  return { x, y, zoom };
}

export function clampZoom(zoom: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(zoom.toFixed(3))));
}

export function zoomAroundPoint(
  viewport: ViewportTransform,
  nextZoom: number,
  pivotX: number,
  pivotY: number,
): ViewportTransform {
  const clamped = clampZoom(nextZoom);
  const worldX = (pivotX - viewport.x) / viewport.zoom;
  const worldY = (pivotY - viewport.y) / viewport.zoom;
  return {
    x: pivotX - worldX * clamped,
    y: pivotY - worldY * clamped,
    zoom: clamped,
  };
}

export function computeColumnPortOffsetY(
  columns: string[],
  targetColumn: string,
  collapsed: boolean,
  scrollTop = 0,
  maxVisibleRows = MAX_VISIBLE_COLUMNS,
): number {
  if (collapsed || columns.length === 0) {
    return NODE_HEADER_HEIGHT / 2;
  }
  const idx = columns.findIndex(
    (c) => c.toLowerCase() === targetColumn.toLowerCase(),
  );
  if (idx < 0) {
    return NODE_HEADER_HEIGHT / 2;
  }

  const listTop = NODE_HEADER_HEIGHT + 4;
  const maxListHeight = Math.min(columns.length, maxVisibleRows) * COLUMN_ROW_HEIGHT;
  const rawY = listTop + idx * COLUMN_ROW_HEIGHT + COLUMN_ROW_HEIGHT / 2 - scrollTop;
  const minY = listTop + COLUMN_ROW_HEIGHT / 2;
  const maxY = listTop + maxListHeight - COLUMN_ROW_HEIGHT / 2;
  return Math.max(minY, Math.min(maxY, rawY));
}

export function computeEdgeGeometry(
  fromRect: NodeRect,
  toRect: NodeRect,
  fromOffsetY: number,
  toOffsetY: number,
  parallelOffset = 0,
): EdgeGeometry {
  const startY = fromRect.y + fromOffsetY;
  const endY = toRect.y + toOffsetY;

  let startSide: "left" | "right";
  let endSide: "left" | "right";

  if (fromRect.x + fromRect.width + 24 <= toRect.x) {
    startSide = "right";
    endSide = "left";
  } else if (toRect.x + toRect.width + 24 <= fromRect.x) {
    startSide = "left";
    endSide = "right";
  } else {
    // Cards stacked vertically or overlapping horizontally: route smoothly out the right side.
    startSide = "right";
    endSide = "right";
  }

  const startX =
    startSide === "right" ? fromRect.x + fromRect.width : fromRect.x;
  const endX = endSide === "right" ? toRect.x + toRect.width : toRect.x;

  let cp1X: number;
  let cp2X: number;
  let cp1Y = startY;
  let cp2Y = endY;

  if (startSide === endSide) {
    const loopOut =
      Math.max(72, Math.abs(endY - startY) * 0.25) + Math.abs(parallelOffset);
    const outerX = Math.max(startX, endX) + loopOut;
    cp1X = outerX + Math.max(0, parallelOffset * 0.5);
    cp2X = outerX + Math.max(0, parallelOffset * 0.5);
  } else {
    const dx = Math.abs(endX - startX);
    const curvature = Math.max(56, Math.min(180, dx * 0.45));
    const startDir = startSide === "right" ? 1 : -1;
    const endDir = endSide === "right" ? 1 : -1;
    cp1X = startX + startDir * curvature;
    cp2X = endX + endDir * curvature;
    cp1Y = startY + parallelOffset;
    cp2Y = endY + parallelOffset;
  }

  // Exact cubic bezier midpoint at t = 0.5.
  const midX =
    0.125 * startX + 0.375 * cp1X + 0.375 * cp2X + 0.125 * endX;
  const midY =
    0.125 * startY + 0.375 * cp1Y + 0.375 * cp2Y + 0.125 * endY;

  const fromLabelX = startX + (startSide === "right" ? 14 : -14);
  const fromLabelY = startY - 9;
  const toLabelX = endX + (endSide === "right" ? 14 : -14);
  const toLabelY = endY - 9;

  const pathD = `M ${startX.toFixed(1)} ${startY.toFixed(1)} C ${cp1X.toFixed(1)} ${cp1Y.toFixed(1)}, ${cp2X.toFixed(1)} ${cp2Y.toFixed(1)}, ${endX.toFixed(1)} ${endY.toFixed(1)}`;

  return {
    pathD,
    startX,
    startY,
    endX,
    endY,
    midX,
    midY,
    startSide,
    endSide,
    fromLabelX,
    fromLabelY,
    toLabelX,
    toLabelY,
  };
}
