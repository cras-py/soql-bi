import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalculatedColumnBadge } from "./CalculatedColumnBadge";
import {
  columnOptionsFor,
  defaultRelationshipInput,
  MODEL_SELECT_CLASS,
  syncRelationshipFormWithDatasets,
  type DataModelContentProps,
} from "./dataModelShared";
import type {
  CalculatedColumn,
  DatasetSummary,
  FilterDirection,
  Measure,
  NodePosition,
  Relationship,
  RelationshipInput,
  SchemaDriftWarning,
} from "../lib/ipc";
import {
  autoArrangeNodes,
  clampZoom,
  computeColumnPortOffsetY,
  computeEdgeGeometry,
  computeFitToView,
  estimateNodeSize,
  NODE_WIDTH,
  resolveNodePositions,
  zoomAroundPoint,
  type NodeRect,
  type NodeSize,
  type ViewportTransform,
} from "../lib/modelLayout";

export interface DataModelCanvasProps extends DataModelContentProps {
  modelLayout?: Record<string, NodePosition>;
  onSaveModelLayout?: (layout: Record<string, NodePosition>) => Promise<void>;
}

const ARROW_MARKERS: Array<{ id: string; color: string; start?: boolean }> = [
  { id: "er-arrow-single", color: "#38bdf8" },
  { id: "er-arrow-bidir", color: "#a78bfa" },
  { id: "er-arrow-bidir-start", color: "#a78bfa", start: true },
  { id: "er-arrow-selected", color: "#7dd3fc" },
  { id: "er-arrow-selected-start", color: "#7dd3fc", start: true },
  { id: "er-arrow-warn", color: "#f59e0b" },
  { id: "er-arrow-warn-start", color: "#f59e0b", start: true },
];

interface ConnectionDraft {
  fromDatasetId: string;
  fromColumn: string;
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  hoveredTarget: { datasetId: string; column: string; valid: boolean } | null;
}

type InspectorState =
  | { mode: "closed" }
  | { mode: "create"; form: RelationshipInput }
  | { mode: "edit"; relationshipId: string; form: RelationshipInput };

export function DataModelCanvas({
  datasets,
  measures,
  calculatedColumns,
  relationships,
  warnings,
  modelLayout,
  onSaveModelLayout,
  onCreateRelationship,
  onUpdateRelationship,
  onDeleteRelationship,
  onEditDerivedTable,
  onNewMeasure,
  onEditMeasure,
  onDeleteMeasure,
  onNewCalculatedColumn,
  onEditCalculatedColumn,
  onDeleteCalculatedColumn,
}: DataModelCanvasProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState<ViewportTransform>({
    x: 0,
    y: 0,
    zoom: 1,
  });
  const viewportStateRef = useRef(viewport);
  viewportStateRef.current = viewport;

  const [collapsedById, setCollapsedById] = useState<Record<string, boolean>>(
    {},
  );
  const [scrollTopById, setScrollTopById] = useState<Record<string, number>>(
    {},
  );
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const [inspector, setInspector] = useState<InspectorState>({
    mode: "closed",
  });
  const [inspectorError, setInspectorError] = useState<string | null>(null);
  const [inspectorSubmitting, setInspectorSubmitting] = useState(false);
  const [canvasError, setCanvasError] = useState<string | null>(null);
  const [connectionDraft, setConnectionDraft] =
    useState<ConnectionDraft | null>(null);

  const datasetById = useMemo(
    () => new Map(datasets.map((d) => [d.id, d])),
    [datasets],
  );

  // Pre-index warnings, measures, calculated columns, and linked columns by table.
  const {
    warningsByRelId,
    warningsByMeasureId,
    warningsByDatasetId,
    brokenColsByDataset,
    measuresByDataset,
    calcColsByDataset,
    unmaterializedCalcByDataset,
    linkedColsByDataset,
  } = useMemo(() => {
    const relWarn = new Map<string, SchemaDriftWarning[]>();
    const measWarn = new Map<string, SchemaDriftWarning[]>();
    const dsWarn = new Map<string, SchemaDriftWarning[]>();
    const brokenCols = new Map<string, Map<string, string>>();
    for (const w of warnings) {
      if (w.targetKind === "relationship") {
        const list = relWarn.get(w.targetId) ?? [];
        list.push(w);
        relWarn.set(w.targetId, list);
      } else if (w.targetKind === "measure") {
        const list = measWarn.get(w.targetId) ?? [];
        list.push(w);
        measWarn.set(w.targetId, list);
      }
      if (w.datasetId) {
        const dList = dsWarn.get(w.datasetId) ?? [];
        dList.push(w);
        dsWarn.set(w.datasetId, dList);
      }
      if (w.missingColumn) {
        const cols = brokenCols.get(w.datasetId) ?? new Map<string, string>();
        cols.set(w.missingColumn.toLowerCase(), w.missingColumn);
        brokenCols.set(w.datasetId, cols);
      }
    }

    const measByDs = new Map<string, Measure[]>();
    for (const m of measures) {
      const list = measByDs.get(m.datasetId) ?? [];
      list.push(m);
      measByDs.set(m.datasetId, list);
    }

    const calcByDs = new Map<string, CalculatedColumn[]>();
    const unmatByDs = new Map<string, CalculatedColumn[]>();
    for (const cc of calculatedColumns) {
      const list = calcByDs.get(cc.datasetId) ?? [];
      list.push(cc);
      calcByDs.set(cc.datasetId, list);

      const ds = datasetById.get(cc.datasetId);
      const isPresent = ds?.columns.some(
        (c) =>
          c.isCalculated && c.name.toLowerCase() === cc.name.toLowerCase(),
      );
      if (!isPresent) {
        const uList = unmatByDs.get(cc.datasetId) ?? [];
        uList.push(cc);
        unmatByDs.set(cc.datasetId, uList);
      }
    }

    const linkedCols = new Map<string, Set<string>>();
    for (const rel of relationships) {
      const f = linkedCols.get(rel.fromDatasetId) ?? new Set<string>();
      f.add(rel.fromColumn.toLowerCase());
      linkedCols.set(rel.fromDatasetId, f);
      const t = linkedCols.get(rel.toDatasetId) ?? new Set<string>();
      t.add(rel.toColumn.toLowerCase());
      linkedCols.set(rel.toDatasetId, t);
    }

    return {
      warningsByRelId: relWarn,
      warningsByMeasureId: measWarn,
      warningsByDatasetId: dsWarn,
      brokenColsByDataset: brokenCols,
      measuresByDataset: measByDs,
      calcColsByDataset: calcByDs,
      unmaterializedCalcByDataset: unmatByDs,
      linkedColsByDataset: linkedCols,
    };
  }, [warnings, measures, calculatedColumns, relationships, datasetById]);

  const sizesById = useMemo(() => {
    const map: Record<string, NodeSize> = {};
    for (const ds of datasets) {
      const dsMeasures = measuresByDataset.get(ds.id) ?? [];
      const brokenCount = brokenColsByDataset.get(ds.id)?.size ?? 0;
      const unmatCount = unmaterializedCalcByDataset.get(ds.id)?.length ?? 0;
      map[ds.id] = estimateNodeSize(ds, {
        measureCount: dsMeasures.length,
        collapsed: Boolean(collapsedById[ds.id]),
        extraRowCount: brokenCount + unmatCount,
      });
    }
    return map;
  }, [
    datasets,
    measuresByDataset,
    brokenColsByDataset,
    unmaterializedCalcByDataset,
    collapsedById,
  ]);

  const [positions, setPositions] = useState<Record<string, NodePosition>>(() =>
    resolveNodePositions(datasets, relationships, modelLayout, sizesById),
  );
  const positionsRef = useRef(positions);
  positionsRef.current = positions;

  const isDraggingCardRef = useRef(false);
  const hasAutoFittedRef = useRef(false);
  const activeDragCleanupRef = useRef<(() => void) | null>(null);
  const lastAppliedModelLayoutRef = useRef<
    Record<string, NodePosition> | undefined
  >(modelLayout);

  const registerActiveDrag = useCallback((cleanup: () => void) => {
    activeDragCleanupRef.current?.();
    activeDragCleanupRef.current = cleanup;
  }, []);

  const clearActiveDrag = useCallback(() => {
    activeDragCleanupRef.current = null;
  }, []);

  // Clean up any active window drag listeners if the canvas unmounts mid-drag.
  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
      activeDragCleanupRef.current = null;
    };
  }, []);

  const allRowNamesFor = useCallback(
    (ds: DatasetSummary): string[] => [
      ...ds.columns.map((c) => c.name),
      ...(unmaterializedCalcByDataset.get(ds.id)?.map((c) => c.name) ?? []),
      ...(brokenColsByDataset.get(ds.id)?.values() ?? []),
    ],
    [unmaterializedCalcByDataset, brokenColsByDataset],
  );

  // Synchronize node positions when persisted modelLayout or datasets change.
  // Only adopt `modelLayout` coordinates when `modelLayout` reference itself changes so
  // collapsing/expanding a card during an in-flight save never snaps a dragged card back.
  useEffect(() => {
    if (isDraggingCardRef.current) return;
    const modelLayoutChanged = lastAppliedModelLayoutRef.current !== modelLayout;
    lastAppliedModelLayoutRef.current = modelLayout;

    setPositions((prev) => {
      const mergedBase: Record<string, NodePosition> = {};
      for (const ds of datasets) {
        if (modelLayoutChanged && modelLayout?.[ds.id]) {
          mergedBase[ds.id] = modelLayout[ds.id];
        } else if (prev[ds.id]) {
          mergedBase[ds.id] = prev[ds.id];
        } else if (modelLayout?.[ds.id]) {
          mergedBase[ds.id] = modelLayout[ds.id];
        }
      }
      return resolveNodePositions(
        datasets,
        relationships,
        mergedBase,
        sizesById,
      );
    });
  }, [datasets, relationships, modelLayout, sizesById]);

  // Keep inspector synchronized when Relationships or Datasets change underneath it.
  useEffect(() => {
    if (
      inspector.mode === "edit" &&
      !relationships.some((r) => r.id === inspector.relationshipId)
    ) {
      setInspector({ mode: "closed" });
    } else if (inspector.mode === "create") {
      setInspector((prev) => {
        if (prev.mode !== "create") return prev;
        const synced = syncRelationshipFormWithDatasets(
          prev.form,
          datasets,
          datasetById,
        );
        return synced === prev.form ? prev : { ...prev, form: synced };
      });
    }
  }, [relationships, datasets, datasetById, inspector.mode, inspector]);

  const fitToView = useCallback(
    (targetPositions?: Record<string, NodePosition>) => {
      const posMap = targetPositions ?? positionsRef.current;
      const rects: NodeRect[] = datasets
        .map((ds) => {
          const pos = posMap[ds.id];
          const size = sizesById[ds.id];
          if (!pos || !size) return null;
          return { x: pos.x, y: pos.y, width: size.width, height: size.height };
        })
        .filter((r): r is NodeRect => r !== null);

      const el = viewportRef.current;
      const width = el?.clientWidth || 960;
      const height = el?.clientHeight || 560;
      setViewport(computeFitToView(rects, width, height));
    },
    [datasets, sizesById],
  );

  const hasDatasets = datasets.length > 0;

  // Auto-fit once positions exist for the current Datasets (including 0 -> N transitions).
  useEffect(() => {
    if (!hasDatasets) {
      hasAutoFittedRef.current = false;
      return;
    }
    if (hasAutoFittedRef.current) return;
    const allPositioned = datasets.every((ds) => positions[ds.id] !== undefined);
    if (!allPositioned) return;
    hasAutoFittedRef.current = true;
    fitToView(positions);
  }, [hasDatasets, datasets, positions, fitToView]);

  // Non-passive wheel zoom around cursor (allowing inner column & Measure lists to scroll naturally).
  useEffect(() => {
    if (!hasDatasets) return;
    const el = viewportRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent) => {
      const target = e.target as HTMLElement | null;
      const scrollEl = target?.closest<HTMLElement>("[data-card-scroll='true']");
      if (scrollEl && scrollEl.scrollHeight > scrollEl.clientHeight) {
        return;
      }
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const pivotX = e.clientX - rect.left;
      const pivotY = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      setViewport((prev) =>
        zoomAroundPoint(prev, prev.zoom * factor, pivotX, pivotY),
      );
    };
    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => el.removeEventListener("wheel", handleWheel);
  }, [hasDatasets]);

  const persistLayout = useCallback(
    async (nextPositions: Record<string, NodePosition>) => {
      if (!onSaveModelLayout) return;
      try {
        await onSaveModelLayout(nextPositions);
      } catch (err) {
        setCanvasError(err instanceof Error ? err.message : String(err));
      }
    },
    [onSaveModelLayout],
  );

  const handleAutoArrange = async () => {
    setCanvasError(null);
    const arranged = autoArrangeNodes(datasets, relationships, sizesById);
    setPositions(arranged);
    fitToView(arranged);
    await persistLayout(arranged);
  };

  const handleDeleteCalculatedColumn = async (calculatedColumnId: string) => {
    if (!onDeleteCalculatedColumn) return;
    setCanvasError(null);
    try {
      await onDeleteCalculatedColumn(calculatedColumnId);
    } catch (err) {
      setCanvasError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteMeasure = async (measureId: string) => {
    if (!onDeleteMeasure) return;
    setCanvasError(null);
    try {
      await onDeleteMeasure(measureId);
    } catch (err) {
      setCanvasError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleZoomStep = (delta: number) => {
    const el = viewportRef.current;
    const pivotX = (el?.clientWidth || 960) / 2;
    const pivotY = (el?.clientHeight || 560) / 2;
    setViewport((prev) =>
      zoomAroundPoint(prev, clampZoom(prev.zoom + delta), pivotX, pivotY),
    );
  };

  const handleResetZoom = () => {
    const el = viewportRef.current;
    const pivotX = (el?.clientWidth || 960) / 2;
    const pivotY = (el?.clientHeight || 560) / 2;
    setViewport((prev) => zoomAroundPoint(prev, 1, pivotX, pivotY));
  };

  // Pan on canvas background drag.
  const handleCanvasMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (
      target.closest("[data-model-card='true']") ||
      target.closest("[data-model-edge='true']")
    ) {
      return;
    }

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const startVp = viewportStateRef.current;
    let moved = false;

    const handleMove = (moveEvent: MouseEvent) => {
      const dx = moveEvent.clientX - startClientX;
      const dy = moveEvent.clientY - startClientY;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true;
      setViewport({
        ...startVp,
        x: startVp.x + dx,
        y: startVp.y + dy,
      });
    };

    const cleanup = () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
      clearActiveDrag();
    };

    const handleUp = () => {
      cleanup();
      if (!moved) {
        setInspector({ mode: "closed" });
        setInspectorError(null);
      }
    };

    registerActiveDrag(cleanup);
    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
  };

  // Drag individual Dataset / Derived Table card by its header.
  const handleCardHeaderMouseDown = (
    datasetId: string,
    e: React.MouseEvent<HTMLDivElement>,
  ) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("button")) return;

    e.stopPropagation();
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const origin = positionsRef.current[datasetId] ?? { x: 48, y: 48 };
    let moved = false;
    let latestPositions = positionsRef.current;
    isDraggingCardRef.current = true;

    const handleMove = (moveEvent: MouseEvent) => {
      const zoom = viewportStateRef.current.zoom || 1;
      const dx = (moveEvent.clientX - startClientX) / zoom;
      const dy = (moveEvent.clientY - startClientY) / zoom;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) moved = true;
      const nextPos: NodePosition = {
        x: Math.round(origin.x + dx),
        y: Math.round(origin.y + dy),
      };
      latestPositions = {
        ...positionsRef.current,
        [datasetId]: nextPos,
      };
      setPositions(latestPositions);
    };

    const cleanup = () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
      isDraggingCardRef.current = false;
      clearActiveDrag();
    };

    const handleUp = () => {
      cleanup();
      if (moved) {
        void persistLayout(latestPositions);
      }
    };

    registerActiveDrag(cleanup);
    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
  };

  // Convert screen client coordinates into world canvas coordinates.
  const clientToWorld = (clientX: number, clientY: number) => {
    const rect = viewportRef.current?.getBoundingClientRect();
    const vp = viewportStateRef.current;
    const localX = clientX - (rect?.left ?? 0);
    const localY = clientY - (rect?.top ?? 0);
    return {
      x: (localX - vp.x) / vp.zoom,
      y: (localY - vp.y) / vp.zoom,
    };
  };

  // Drag from a column port to another table's column to create a Relationship.
  const handlePortMouseDown = (
    fromDatasetId: string,
    fromColumn: string,
    side: "left" | "right",
    e: React.MouseEvent,
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    setCanvasError(null);

    const ds = datasetById.get(fromDatasetId);
    const pos = positionsRef.current[fromDatasetId];
    const size = sizesById[fromDatasetId];
    if (!ds || !pos || !size) return;

    const portOffsetY = computeColumnPortOffsetY(
      allRowNamesFor(ds),
      fromColumn,
      Boolean(collapsedById[ds.id]),
      scrollTopById[ds.id] ?? 0,
    );
    const startX = side === "right" ? pos.x + size.width : pos.x;
    const startY = pos.y + portOffsetY;

    let latestDraft: ConnectionDraft = {
      fromDatasetId,
      fromColumn,
      startX,
      startY,
      currentX: startX,
      currentY: startY,
      hoveredTarget: null,
    };
    setConnectionDraft(latestDraft);

    const findPortTarget = (
      targetEl: EventTarget | null,
      clientX: number,
      clientY: number,
    ): { datasetId: string; column: string } | null => {
      const fromDirect =
        targetEl instanceof HTMLElement
          ? targetEl.closest<HTMLElement>("[data-column-drop='true']")
          : null;
      const hitEl =
        fromDirect ??
        (typeof document.elementFromPoint === "function"
          ? document
              .elementFromPoint(clientX, clientY)
              ?.closest<HTMLElement>("[data-column-drop='true']")
          : null);
      if (!hitEl) return null;
      const dsId = hitEl.dataset.datasetId;
      const col = hitEl.dataset.columnName;
      if (!dsId || !col) return null;
      return { datasetId: dsId, column: col };
    };

    const handleMove = (moveEvent: MouseEvent) => {
      const world = clientToWorld(moveEvent.clientX, moveEvent.clientY);
      const hit = findPortTarget(
        moveEvent.target,
        moveEvent.clientX,
        moveEvent.clientY,
      );
      latestDraft = {
        ...latestDraft,
        currentX: world.x,
        currentY: world.y,
        hoveredTarget: hit
          ? {
              datasetId: hit.datasetId,
              column: hit.column,
              valid: hit.datasetId !== fromDatasetId,
            }
          : null,
      };
      setConnectionDraft(latestDraft);
    };

    const cleanup = () => {
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
      clearActiveDrag();
    };

    const handleUp = (upEvent: MouseEvent) => {
      cleanup();
      const hit =
        findPortTarget(upEvent.target, upEvent.clientX, upEvent.clientY) ??
        latestDraft.hoveredTarget;
      setConnectionDraft(null);

      if (!hit) return;
      if (hit.datasetId === fromDatasetId) {
        setCanvasError(
          "A Relationship cannot link a Dataset or Derived Table to itself.",
        );
        return;
      }

      const candidate: RelationshipInput = {
        fromDatasetId,
        fromColumn,
        toDatasetId: hit.datasetId,
        toColumn: hit.column,
        filterDirection: "single",
      };
      void (async () => {
        try {
          await onCreateRelationship(candidate);
          setCanvasError(null);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          setCanvasError(message);
          setInspectorError(message);
          setInspector({ mode: "create", form: candidate });
        }
      })();
    };

    registerActiveDrag(cleanup);
    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
  };

  // Compute SVG edge geometries, fanning out parallel edges between the same table pair.
  const renderedEdges = useMemo(() => {
    const pairCounts = new Map<string, number>();
    const pairIndex = new Map<string, number>();
    const pairKey = (a: string, b: string) => (a < b ? `${a}::${b}` : `${b}::${a}`);
    for (const rel of relationships) {
      const k = pairKey(rel.fromDatasetId, rel.toDatasetId);
      pairCounts.set(k, (pairCounts.get(k) ?? 0) + 1);
    }

    return relationships
      .map((rel) => {
        const fromDs = datasetById.get(rel.fromDatasetId);
        const toDs = datasetById.get(rel.toDatasetId);
        const fromPos = positions[rel.fromDatasetId];
        const toPos = positions[rel.toDatasetId];
        const fromSize = sizesById[rel.fromDatasetId];
        const toSize = sizesById[rel.toDatasetId];
        if (!fromDs || !toDs || !fromPos || !toPos || !fromSize || !toSize) {
          return null;
        }

        const fromOffsetY = computeColumnPortOffsetY(
          allRowNamesFor(fromDs),
          rel.fromColumn,
          Boolean(collapsedById[fromDs.id]),
          scrollTopById[fromDs.id] ?? 0,
        );
        const toOffsetY = computeColumnPortOffsetY(
          allRowNamesFor(toDs),
          rel.toColumn,
          Boolean(collapsedById[toDs.id]),
          scrollTopById[toDs.id] ?? 0,
        );

        const k = pairKey(rel.fromDatasetId, rel.toDatasetId);
        const total = pairCounts.get(k) ?? 1;
        const idx = pairIndex.get(k) ?? 0;
        pairIndex.set(k, idx + 1);
        const parallelOffset = total > 1 ? (idx - (total - 1) / 2) * 36 : 0;

        const geom = computeEdgeGeometry(
          { ...fromPos, ...fromSize },
          { ...toPos, ...toSize },
          fromOffsetY,
          toOffsetY,
          parallelOffset,
        );
        const relWarnings = warningsByRelId.get(rel.id) ?? [];
        const isBidir = rel.filterDirection === "bidirectional";
        const tooltip = `${fromDs.name}.${rel.fromColumn} ${isBidir ? "↔" : "→"} ${toDs.name}.${rel.toColumn}`;

        return {
          rel,
          fromName: fromDs.name,
          toName: toDs.name,
          geom,
          relWarnings,
          isBidir,
          tooltip,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
  }, [
    relationships,
    datasetById,
    positions,
    sizesById,
    collapsedById,
    scrollTopById,
    warningsByRelId,
    allRowNamesFor,
  ]);

  const selectedRelId =
    inspector.mode === "edit" ? inspector.relationshipId : null;

  const openCreateInspector = () => {
    setInspectorError(null);
    setCanvasError(null);
    setInspector({
      mode: "create",
      form: defaultRelationshipInput(datasets),
    });
  };

  const openEditInspector = (rel: Relationship) => {
    setInspectorError(null);
    setCanvasError(null);
    setInspector({
      mode: "edit",
      relationshipId: rel.id,
      form: {
        fromDatasetId: rel.fromDatasetId,
        fromColumn: rel.fromColumn,
        toDatasetId: rel.toDatasetId,
        toColumn: rel.toColumn,
        filterDirection: rel.filterDirection,
      },
    });
  };

  const updateInspectorDataset = (side: "from" | "to", id: string) => {
    const ds = datasetById.get(id);
    const firstCol = ds?.columns[0]?.name ?? "";
    setInspector((prev) => {
      if (prev.mode === "closed") return prev;
      return {
        ...prev,
        form:
          side === "from"
            ? { ...prev.form, fromDatasetId: id, fromColumn: firstCol }
            : { ...prev.form, toDatasetId: id, toColumn: firstCol },
      };
    });
  };

  const handleInspectorSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inspector.mode === "closed") return;
    setInspectorError(null);
    setInspectorSubmitting(true);
    try {
      if (inspector.mode === "edit") {
        await onUpdateRelationship(inspector.relationshipId, inspector.form);
      } else {
        await onCreateRelationship(inspector.form);
      }
      setInspector({ mode: "closed" });
    } catch (err) {
      setInspectorError(err instanceof Error ? err.message : String(err));
    } finally {
      setInspectorSubmitting(false);
    }
  };

  const handleInspectorDelete = async (relId: string) => {
    setInspectorError(null);
    setInspectorSubmitting(true);
    try {
      await onDeleteRelationship(relId);
      setInspector({ mode: "closed" });
    } catch (err) {
      setInspectorError(err instanceof Error ? err.message : String(err));
    } finally {
      setInspectorSubmitting(false);
    }
  };

  if (datasets.length === 0) {
    return (
      <div className="mx-5 mb-5 flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 bg-slate-900/20 p-8 text-center">
        <p className="text-sm font-medium text-slate-300">
          No Datasets in the Data Model yet
        </p>
        <p className="mt-1 max-w-md text-xs text-slate-500">
          Run one or more SOQL Queries (or create a Derived Table) to visualize
          Datasets, Derived Tables, Calculated Columns, Measures, and
          Relationships on the ER diagram canvas.
        </p>
      </div>
    );
  }

  const hoveredEdge = hoveredEdgeId
    ? renderedEdges.find((e) => e.rel.id === hoveredEdgeId) ?? null
    : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-5 pb-5">
      {/* Diagram Toolbar */}
      <div className="mb-2.5 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-1.5 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <div
            role="group"
            aria-label="Canvas zoom controls"
            className="inline-flex items-center overflow-hidden rounded-md border border-slate-700 bg-slate-950"
          >
            <button
              type="button"
              aria-label="Zoom out"
              onClick={() => handleZoomStep(-0.15)}
              className="px-2 py-1 text-slate-300 hover:bg-slate-800 hover:text-slate-100"
            >
              −
            </button>
            <button
              type="button"
              aria-label="Reset zoom to 100%"
              onClick={handleResetZoom}
              className="min-w-[46px] border-x border-slate-800 px-2 py-1 font-mono text-[11px] text-slate-200 hover:bg-slate-800"
            >
              {Math.round(viewport.zoom * 100)}%
            </button>
            <button
              type="button"
              aria-label="Zoom in"
              onClick={() => handleZoomStep(0.15)}
              className="px-2 py-1 text-slate-300 hover:bg-slate-800 hover:text-slate-100"
            >
              +
            </button>
          </div>

          <button
            type="button"
            onClick={() => fitToView()}
            className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 font-medium text-slate-200 hover:bg-slate-800"
          >
            Fit to View
          </button>

          <button
            type="button"
            onClick={() => void handleAutoArrange()}
            className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 font-medium text-slate-200 hover:bg-slate-800"
          >
            Auto-Arrange
          </button>

          <button
            type="button"
            disabled={datasets.length < 2}
            onClick={openCreateInspector}
            className="rounded-md border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 font-medium text-sky-200 hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            + Relationship
          </button>
        </div>

        <span className="text-[11px] text-slate-400">
          Drag headers to arrange · Drag column ports to link · Click any
          Relationship to edit
        </span>
      </div>

      {canvasError && (
        <div
          role="alert"
          className="mb-2.5 flex shrink-0 items-center justify-between gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-200"
        >
          <span>{canvasError}</span>
          <button
            type="button"
            aria-label="Dismiss diagram error"
            onClick={() => setCanvasError(null)}
            className="rounded px-1.5 py-0.5 text-rose-200 hover:bg-rose-500/20"
          >
            ×
          </button>
        </div>
      )}

      {/* Canvas + Optional Compact Side Inspector Drawer */}
      <div className="flex min-h-0 flex-1 gap-3 overflow-hidden">
        <div
          ref={viewportRef}
          data-testid="data-model-canvas"
          onMouseDown={handleCanvasMouseDown}
          className="relative min-h-[380px] flex-1 cursor-grab overflow-hidden rounded-xl border border-slate-800 bg-slate-950 active:cursor-grabbing"
          style={{
            backgroundImage:
              "radial-gradient(rgba(100, 116, 139, 0.25) 1px, transparent 1px)",
            backgroundSize: `${Math.max(12, Math.round(24 * viewport.zoom))}px ${Math.max(12, Math.round(24 * viewport.zoom))}px`,
            backgroundPosition: `${viewport.x}px ${viewport.y}px`,
          }}
        >
          {/* Transformed World Layer */}
          <div
            data-testid="canvas-world"
            className="absolute left-0 top-0 origin-top-left"
            style={{
              transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
            }}
          >
            {/* SVG Relationship Edges Layer */}
            <svg
              aria-label="Data Model Relationships"
              className="pointer-events-none absolute left-0 top-0 overflow-visible"
              width={1}
              height={1}
            >
              <defs>
                {ARROW_MARKERS.map((m) => (
                  <marker
                    key={m.id}
                    id={m.id}
                    viewBox="0 0 10 10"
                    refX={m.start ? "2" : "8"}
                    refY="5"
                    markerWidth="7"
                    markerHeight="7"
                    orient="auto"
                  >
                    <path
                      d={
                        m.start
                          ? "M 10 1.5 L 1.5 5 L 10 8.5 z"
                          : "M 0 1.5 L 8.5 5 L 0 8.5 z"
                      }
                      fill={m.color}
                    />
                  </marker>
                ))}
              </defs>

              {renderedEdges.map(
                ({ rel, geom, relWarnings, isBidir, tooltip }) => {
                  const hasWarning = relWarnings.length > 0;
                  const isSelected = selectedRelId === rel.id;
                  const isHovered = hoveredEdgeId === rel.id;

                  const stroke = hasWarning
                    ? "#f59e0b"
                    : isSelected
                      ? "#7dd3fc"
                      : isBidir
                        ? "#a78bfa"
                        : "#38bdf8";

                  const markerEnd = hasWarning
                    ? "url(#er-arrow-warn)"
                    : isSelected
                      ? "url(#er-arrow-selected)"
                      : isBidir
                        ? "url(#er-arrow-bidir)"
                        : "url(#er-arrow-single)";

                  const markerStart = isBidir
                    ? hasWarning
                      ? "url(#er-arrow-warn-start)"
                      : isSelected
                        ? "url(#er-arrow-selected-start)"
                        : "url(#er-arrow-bidir-start)"
                    : undefined;

                  return (
                    <g
                      key={rel.id}
                      data-model-edge="true"
                      data-relationship-id={rel.id}
                      role="button"
                      tabIndex={0}
                      aria-label={`Relationship ${tooltip}`}
                      className="pointer-events-auto cursor-pointer focus:outline-none"
                      onMouseEnter={() => setHoveredEdgeId(rel.id)}
                      onMouseLeave={() =>
                        setHoveredEdgeId((prev) =>
                          prev === rel.id ? null : prev,
                        )
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        openEditInspector(rel);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          openEditInspector(rel);
                        }
                      }}
                    >
                      <title>{tooltip}</title>
                      {/* Wide transparent hit area for reliable edge clicking */}
                      <path
                        d={geom.pathD}
                        fill="none"
                        stroke="transparent"
                        strokeWidth={16}
                      />
                      {/* Selection glow */}
                      {isSelected && (
                        <path
                          d={geom.pathD}
                          fill="none"
                          stroke="#38bdf8"
                          strokeOpacity={0.28}
                          strokeWidth={7}
                        />
                      )}
                      {/* Visible cubic-bezier connector */}
                      <path
                        d={geom.pathD}
                        fill="none"
                        stroke={stroke}
                        strokeWidth={isSelected || isHovered ? 2.8 : 2}
                        strokeDasharray={hasWarning ? "6 4" : undefined}
                        markerEnd={markerEnd}
                        markerStart={markerStart}
                      />
                      {/* Cardinality endpoint annotations */}
                      <text
                        x={geom.fromLabelX}
                        y={geom.fromLabelY}
                        textAnchor="middle"
                        className="select-none fill-slate-300 font-mono text-[10px] font-semibold"
                      >
                        1
                      </text>
                      <text
                        x={geom.toLabelX}
                        y={geom.toLabelY}
                        textAnchor="middle"
                        className="select-none fill-slate-300 font-mono text-[10px] font-semibold"
                      >
                        *
                      </text>
                      {/* Midpoint direction pill */}
                      <g transform={`translate(${geom.midX}, ${geom.midY})`}>
                        <rect
                          x={hasWarning ? -30 : -24}
                          y={-10}
                          width={hasWarning ? 60 : 48}
                          height={20}
                          rx={10}
                          fill={
                            hasWarning
                              ? "#451a03"
                              : isSelected
                                ? "#0c4a6e"
                                : "#0f172a"
                          }
                          stroke={stroke}
                          strokeWidth={isSelected ? 1.5 : 1}
                        />
                        <text
                          x={0}
                          y={3.5}
                          textAnchor="middle"
                          className="select-none font-mono text-[10px] font-semibold"
                          fill={
                            hasWarning
                              ? "#fcd34d"
                              : isBidir
                                ? "#ddd6fe"
                                : "#bae6fd"
                          }
                        >
                          {hasWarning ? "⚠ " : ""}
                          {isBidir ? "1 ↔ *" : "1 → *"}
                        </text>
                      </g>
                    </g>
                  );
                },
              )}
            </svg>

            {/* Draggable Dataset & Derived Table Cards */}
            {datasets.map((ds) => {
              const pos = positions[ds.id] ?? { x: 48, y: 48 };
              const collapsed = Boolean(collapsedById[ds.id]);
              const linkedCols = linkedColsByDataset.get(ds.id) ?? new Set();
              const brokenCols =
                brokenColsByDataset.get(ds.id) ?? new Map<string, string>();
              const dsMeasures = measuresByDataset.get(ds.id) ?? [];
              const dsCalcCols = calcColsByDataset.get(ds.id) ?? [];
              const unmatCalcCols =
                unmaterializedCalcByDataset.get(ds.id) ?? [];
              const dsWarnings = warningsByDatasetId.get(ds.id) ?? [];
              const hasDrift = dsWarnings.length > 0;

              return (
                <div
                  key={ds.id}
                  data-model-card="true"
                  data-dataset-id={ds.id}
                  className={`absolute select-none rounded-xl border bg-slate-900/95 shadow-lg shadow-black/40 ${
                    hasDrift
                      ? "border-amber-500/60"
                      : ds.isDerived
                        ? "border-violet-500/40"
                        : "border-slate-700/90"
                  }`}
                  style={{
                    left: pos.x,
                    top: pos.y,
                    width: NODE_WIDTH,
                  }}
                >
                  {/* Card Header (Drag Handle) */}
                  <div
                    data-testid={`card-header-${ds.id}`}
                    onMouseDown={(e) => handleCardHeaderMouseDown(ds.id, e)}
                    className={`flex h-[56px] cursor-move flex-col justify-center gap-1 rounded-t-xl border-b px-3 ${
                      ds.isDerived
                        ? "border-violet-500/30 bg-violet-950/40"
                        : "border-slate-800 bg-slate-900"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <button
                          type="button"
                          aria-label={
                            collapsed
                              ? `Expand ${ds.name}`
                              : `Collapse ${ds.name}`
                          }
                          onClick={() =>
                            setCollapsedById((prev) => ({
                              ...prev,
                              [ds.id]: !prev[ds.id],
                            }))
                          }
                          className="shrink-0 rounded px-1 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                        >
                          {collapsed ? "▸" : "▾"}
                        </button>
                        <span
                          title={ds.name}
                          className="truncate text-xs font-semibold text-slate-100"
                        >
                          {ds.name}
                        </span>
                        {hasDrift && (
                          <span
                            title={dsWarnings.map((w) => w.message).join("\n")}
                            className="shrink-0 text-[11px] text-amber-300"
                          >
                            ⚠
                          </span>
                        )}
                      </div>
                      <span className="shrink-0 font-mono text-[10px] text-slate-400">
                        {ds.rowCount.toLocaleString()} rows
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-1.5">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                          ds.isDerived
                            ? "bg-violet-500/20 text-violet-200"
                            : "bg-sky-500/15 text-sky-300"
                        }`}
                      >
                        {ds.isDerived ? "Derived" : "Dataset"}
                      </span>
                      <div className="flex items-center gap-1">
                        {!ds.isDerived && onNewCalculatedColumn && (
                          <button
                            type="button"
                            aria-label={`Add Calculated Column on ${ds.name}`}
                            onClick={() => onNewCalculatedColumn(ds.id)}
                            className="rounded border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] font-medium text-cyan-200 hover:bg-cyan-500/20"
                          >
                            + fx
                          </button>
                        )}
                        {onNewMeasure && (
                          <button
                            type="button"
                            aria-label={`Add Measure on ${ds.name}`}
                            onClick={() => onNewMeasure(ds.id)}
                            className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-200 hover:bg-emerald-500/20"
                          >
                            + Σ
                          </button>
                        )}
                        {ds.isDerived && onEditDerivedTable && (
                          <button
                            type="button"
                            aria-label={`Edit Derived Table ${ds.name}`}
                            onClick={() => onEditDerivedTable(ds.id)}
                            className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-800 hover:text-slate-100"
                          >
                            Edit SQL
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Scrollable Columns List */}
                  {!collapsed && (
                    <>
                      <ul
                        data-card-scroll="true"
                        onScroll={(e) => {
                          const top = e.currentTarget.scrollTop;
                          setScrollTopById((prev) =>
                            prev[ds.id] === top ? prev : { ...prev, [ds.id]: top },
                          );
                        }}
                        className="max-h-[268px] divide-y divide-slate-800/50 overflow-y-auto py-1 text-xs"
                      >
                        {ds.columns.map((col) => {
                          const isLinked = linkedCols.has(
                            col.name.toLowerCase(),
                          );
                          const matchingCalc = col.isCalculated
                            ? dsCalcCols.find(
                                (cc) =>
                                  cc.name.toLowerCase() ===
                                  col.name.toLowerCase(),
                              )
                            : undefined;
                          const isDropHovered =
                            connectionDraft?.hoveredTarget?.datasetId ===
                              ds.id &&
                            connectionDraft.hoveredTarget.column.toLowerCase() ===
                              col.name.toLowerCase();
                          const dropHighlight = isDropHovered
                            ? connectionDraft?.hoveredTarget?.valid
                              ? "bg-sky-500/25 ring-1 ring-inset ring-sky-400"
                              : "bg-rose-500/20 ring-1 ring-inset ring-rose-400"
                            : "hover:bg-slate-800/50";

                          return (
                            <li
                              key={col.name}
                              data-column-drop="true"
                              data-dataset-id={ds.id}
                              data-column-name={col.name}
                              className={`group relative flex h-[26px] items-center justify-between px-5 ${dropHighlight}`}
                            >
                              {/* Left connection port (positioned inside row padding so overflow-y never clips it) */}
                              <button
                                type="button"
                                aria-label={`Connect from ${ds.name}.${col.name} (left)`}
                                title={`Drag to link ${ds.name}.${col.name}`}
                                onMouseDown={(e) =>
                                  handlePortMouseDown(
                                    ds.id,
                                    col.name,
                                    "left",
                                    e,
                                  )
                                }
                                className={`absolute left-1 top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full border transition ${
                                  isLinked
                                    ? "border-sky-400 bg-sky-500"
                                    : "border-slate-600 bg-slate-900 opacity-0 group-hover:opacity-100 hover:border-sky-400 hover:bg-sky-500"
                                }`}
                              />

                              <span
                                className={`inline-flex min-w-0 items-center gap-1.5 truncate font-mono text-[11px] ${
                                  isLinked
                                    ? "font-semibold text-sky-300"
                                    : "text-slate-200"
                                }`}
                              >
                                {col.isCalculated && <CalculatedColumnBadge />}
                                <span className="truncate">
                                  {isLinked ? "⚷ " : ""}
                                  {col.name}
                                </span>
                              </span>

                              <span className="ml-2 flex shrink-0 items-center gap-1 font-mono text-[10px] text-slate-400">
                                {matchingCalc && onEditCalculatedColumn && (
                                  <button
                                    type="button"
                                    aria-label={`Edit Calculated Column ${matchingCalc.name}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onEditCalculatedColumn(matchingCalc);
                                    }}
                                    className="rounded px-1 text-slate-400 hover:bg-slate-800 hover:text-cyan-200"
                                  >
                                    ✎
                                  </button>
                                )}
                                {matchingCalc && onDeleteCalculatedColumn && (
                                  <button
                                    type="button"
                                    aria-label={`Delete Calculated Column ${matchingCalc.name}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleDeleteCalculatedColumn(
                                        matchingCalc.id,
                                      );
                                    }}
                                    className="rounded px-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-200"
                                  >
                                    ×
                                  </button>
                                )}
                                <span className="max-w-[78px] truncate">
                                  {col.duckdbType}
                                </span>
                              </span>

                              {/* Right connection port */}
                              <button
                                type="button"
                                aria-label={`Connect from ${ds.name}.${col.name}`}
                                title={`Drag to link ${ds.name}.${col.name}`}
                                onMouseDown={(e) =>
                                  handlePortMouseDown(
                                    ds.id,
                                    col.name,
                                    "right",
                                    e,
                                  )
                                }
                                className={`absolute right-1 top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full border transition ${
                                  isLinked
                                    ? "border-sky-400 bg-sky-500"
                                    : "border-slate-600 bg-slate-900 opacity-0 group-hover:opacity-100 hover:border-sky-400 hover:bg-sky-500"
                                }`}
                              />
                            </li>
                          );
                        })}

                        {/* Unmaterialized / broken Calculated Columns */}
                        {unmatCalcCols.map((cc) => (
                          <li
                            key={`broken-cc-${cc.id}`}
                            title={cc.lastError ?? undefined}
                            className="flex h-[26px] items-center justify-between bg-amber-500/10 px-3 text-[11px] text-amber-200"
                          >
                            <span className="inline-flex min-w-0 items-center gap-1.5 truncate font-mono">
                              <CalculatedColumnBadge />
                              <span className="truncate">⚠ {cc.name}</span>
                            </span>
                            <span className="ml-1 flex shrink-0 items-center gap-1">
                              {onEditCalculatedColumn && (
                                <button
                                  type="button"
                                  aria-label={`Edit Calculated Column ${cc.name}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onEditCalculatedColumn(cc);
                                  }}
                                  className="rounded px-1 text-amber-200 hover:bg-amber-500/20"
                                >
                                  ✎
                                </button>
                              )}
                              {onDeleteCalculatedColumn && (
                                <button
                                  type="button"
                                  aria-label={`Delete Calculated Column ${cc.name}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleDeleteCalculatedColumn(cc.id);
                                  }}
                                  className="rounded px-1 text-rose-200 hover:bg-rose-500/20"
                                >
                                  ×
                                </button>
                              )}
                            </span>
                          </li>
                        ))}

                        {/* Missing / drifted columns referenced by Relationships */}
                        {[...brokenCols.values()].map((missing) => (
                          <li
                            key={`missing-${missing}`}
                            className="flex h-[26px] items-center justify-between bg-amber-500/10 px-3 text-[11px] text-amber-200"
                          >
                            <span className="truncate font-mono">
                              ⚠ {missing}
                            </span>
                            <span className="text-[10px]">missing</span>
                          </li>
                        ))}
                      </ul>

                      {/* Compact Measures Section */}
                      {dsMeasures.length > 0 && (
                        <div className="border-t border-slate-800 bg-emerald-950/20 px-2.5 py-1.5">
                          <div className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-emerald-300/80">
                            <span>Measures ({dsMeasures.length})</span>
                          </div>
                          <ul
                            data-card-scroll="true"
                            className="max-h-[144px] space-y-0.5 overflow-y-auto"
                          >
                            {dsMeasures.map((m) => {
                              const mWarn = warningsByMeasureId.get(m.id) ?? [];
                              return (
                                <li
                                  key={m.id}
                                  className={`flex h-[24px] items-center justify-between gap-1 rounded px-1.5 text-[11px] ${
                                    mWarn.length > 0
                                      ? "bg-amber-500/10 text-amber-200"
                                      : "hover:bg-emerald-500/10"
                                  }`}
                                >
                                  <button
                                    type="button"
                                    aria-label={`Edit Measure ${m.name}`}
                                    onClick={() => onEditMeasure?.(m)}
                                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                                  >
                                    <span className="font-mono text-[10px] font-bold text-emerald-300">
                                      Σ
                                    </span>
                                    <span className="truncate font-medium text-slate-200">
                                      {mWarn.length > 0 ? "⚠ " : ""}
                                      {m.name}
                                    </span>
                                  </button>
                                  {onDeleteMeasure && (
                                    <button
                                      type="button"
                                      aria-label={`Delete Measure ${m.name}`}
                                      onClick={() =>
                                        void handleDeleteMeasure(m.id)
                                      }
                                      className="shrink-0 rounded px-1 text-[10px] text-slate-400 hover:bg-rose-500/20 hover:text-rose-200"
                                    >
                                      ×
                                    </button>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })}

            {/* Top-layer SVG overlay for live rubber-band Relationship preview so it renders above cards */}
            {connectionDraft && (
              <svg
                aria-hidden="true"
                className="pointer-events-none absolute left-0 top-0 z-20 overflow-visible"
                width={1}
                height={1}
              >
                <defs>
                  <marker
                    id="er-arrow-preview-valid"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="7"
                    markerHeight="7"
                    orient="auto"
                  >
                    <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#38bdf8" />
                  </marker>
                  <marker
                    id="er-arrow-preview-invalid"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="7"
                    markerHeight="7"
                    orient="auto"
                  >
                    <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#fb7185" />
                  </marker>
                </defs>
                <path
                  data-testid="connection-preview-edge"
                  d={(() => {
                    const dx = Math.abs(
                      connectionDraft.currentX - connectionDraft.startX,
                    );
                    const c = Math.max(48, Math.min(160, dx * 0.45));
                    const dir =
                      connectionDraft.currentX >= connectionDraft.startX
                        ? 1
                        : -1;
                    const cp1X = connectionDraft.startX + dir * c;
                    const cp2X = connectionDraft.currentX - dir * c;
                    return `M ${connectionDraft.startX.toFixed(1)} ${connectionDraft.startY.toFixed(1)} C ${cp1X.toFixed(1)} ${connectionDraft.startY.toFixed(1)}, ${cp2X.toFixed(1)} ${connectionDraft.currentY.toFixed(1)}, ${connectionDraft.currentX.toFixed(1)} ${connectionDraft.currentY.toFixed(1)}`;
                  })()}
                  fill="none"
                  stroke={
                    connectionDraft.hoveredTarget?.valid === false
                      ? "#fb7185"
                      : "#38bdf8"
                  }
                  strokeWidth={2.2}
                  strokeDasharray="6 4"
                  markerEnd={
                    connectionDraft.hoveredTarget?.valid === false
                      ? "url(#er-arrow-preview-invalid)"
                      : "url(#er-arrow-preview-valid)"
                  }
                />
              </svg>
            )}
          </div>

          {/* Floating Edge Hover Tooltip */}
          {hoveredEdge && (
            <div
              role="tooltip"
              className="pointer-events-none absolute bottom-3 left-3 z-10 rounded-lg border border-slate-700 bg-slate-900/95 px-3 py-1.5 text-xs shadow-lg"
            >
              <div className="font-mono text-slate-100">
                {hoveredEdge.tooltip}
              </div>
              <div className="text-[11px] text-slate-400">
                {hoveredEdge.isBidir
                  ? "Bidirectional filter propagation (1 ↔ many)"
                  : "Single-direction filter propagation (1 → many)"}
              </div>
              {hoveredEdge.relWarnings.length > 0 && (
                <div className="mt-1 text-[11px] text-amber-300">
                  ⚠ {hoveredEdge.relWarnings[0].message}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Compact Side Inspector Drawer for Creating or Editing a Relationship */}
        {inspector.mode !== "closed" && (
          <aside
            aria-label="Relationship Inspector"
            className="flex w-72 shrink-0 flex-col gap-3 overflow-y-auto rounded-xl border border-slate-800 bg-slate-900/80 p-4 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                {inspector.mode === "edit"
                  ? "Edit Relationship"
                  : "New Relationship"}
              </h3>
              <button
                type="button"
                aria-label="Close Relationship inspector"
                onClick={() => {
                  setInspector({ mode: "closed" });
                  setInspectorError(null);
                }}
                className="rounded px-1.5 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                ×
              </button>
            </div>

            {inspector.mode === "edit" &&
              (warningsByRelId.get(inspector.relationshipId)?.length ?? 0) >
                0 && (
                <div
                  role="alert"
                  className="space-y-1 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px] text-amber-200"
                >
                  {warningsByRelId
                    .get(inspector.relationshipId)!
                    .map((w, idx) => (
                      <p key={idx}>⚠ {w.message}</p>
                    ))}
                </div>
              )}

            <form onSubmit={handleInspectorSubmit} className="space-y-3">
              <label className="flex flex-col gap-1">
                <span className="text-slate-400">From Dataset (1)</span>
                <select
                  aria-label="Inspector From Dataset"
                  value={inspector.form.fromDatasetId}
                  onChange={(e) =>
                    updateInspectorDataset("from", e.target.value)
                  }
                  className={MODEL_SELECT_CLASS}
                >
                  {datasets.map((ds) => (
                    <option
                      key={ds.id}
                      value={ds.id}
                      className="bg-slate-950 text-slate-100"
                    >
                      {ds.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-slate-400">From Column</span>
                {(() => {
                  const opts = columnOptionsFor(
                    datasetById.get(inspector.form.fromDatasetId),
                    inspector.form.fromColumn,
                  );
                  return (
                    <select
                      aria-label="Inspector From Column"
                      value={inspector.form.fromColumn}
                      onChange={(e) =>
                        setInspector((prev) =>
                          prev.mode === "closed"
                            ? prev
                            : {
                                ...prev,
                                form: {
                                  ...prev.form,
                                  fromColumn: e.target.value,
                                },
                              },
                        )
                      }
                      className={MODEL_SELECT_CLASS}
                    >
                      {opts.missingSelected && (
                        <option
                          value={opts.missingSelected}
                          className="bg-slate-950 text-amber-300"
                        >
                          ⚠ {opts.missingSelected} (missing)
                        </option>
                      )}
                      {opts.cols.map((col) => (
                        <option
                          key={col.name}
                          value={col.name}
                          className="bg-slate-950 text-slate-100"
                        >
                          {col.name}
                          {col.isCalculated ? " [fx]" : ""} ({col.duckdbType})
                        </option>
                      ))}
                    </select>
                  );
                })()}
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-slate-400">To Dataset (many)</span>
                <select
                  aria-label="Inspector To Dataset"
                  value={inspector.form.toDatasetId}
                  onChange={(e) => updateInspectorDataset("to", e.target.value)}
                  className={MODEL_SELECT_CLASS}
                >
                  {datasets.map((ds) => (
                    <option
                      key={ds.id}
                      value={ds.id}
                      className="bg-slate-950 text-slate-100"
                    >
                      {ds.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-slate-400">To Column</span>
                {(() => {
                  const opts = columnOptionsFor(
                    datasetById.get(inspector.form.toDatasetId),
                    inspector.form.toColumn,
                  );
                  return (
                    <select
                      aria-label="Inspector To Column"
                      value={inspector.form.toColumn}
                      onChange={(e) =>
                        setInspector((prev) =>
                          prev.mode === "closed"
                            ? prev
                            : {
                                ...prev,
                                form: {
                                  ...prev.form,
                                  toColumn: e.target.value,
                                },
                              },
                        )
                      }
                      className={MODEL_SELECT_CLASS}
                    >
                      {opts.missingSelected && (
                        <option
                          value={opts.missingSelected}
                          className="bg-slate-950 text-amber-300"
                        >
                          ⚠ {opts.missingSelected} (missing)
                        </option>
                      )}
                      {opts.cols.map((col) => (
                        <option
                          key={col.name}
                          value={col.name}
                          className="bg-slate-950 text-slate-100"
                        >
                          {col.name}
                          {col.isCalculated ? " [fx]" : ""} ({col.duckdbType})
                        </option>
                      ))}
                    </select>
                  );
                })()}
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-slate-400">Filter Direction</span>
                <select
                  aria-label="Inspector Filter Direction"
                  value={inspector.form.filterDirection}
                  onChange={(e) =>
                    setInspector((prev) =>
                      prev.mode === "closed"
                        ? prev
                        : {
                            ...prev,
                            form: {
                              ...prev.form,
                              filterDirection: e.target
                                .value as FilterDirection,
                            },
                          },
                    )
                  }
                  className={MODEL_SELECT_CLASS}
                >
                  <option value="single" className="bg-slate-950 text-slate-100">
                    Single (1 → many)
                  </option>
                  <option
                    value="bidirectional"
                    className="bg-slate-950 text-slate-100"
                  >
                    Bidirectional (1 ↔ many)
                  </option>
                </select>
              </label>

              {inspectorError && (
                <div
                  role="alert"
                  className="rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-200"
                >
                  {inspectorError}
                </div>
              )}

              <div className="flex flex-col gap-2 pt-1">
                <button
                  type="submit"
                  disabled={
                    inspectorSubmitting ||
                    !inspector.form.fromColumn ||
                    !inspector.form.toColumn
                  }
                  className="w-full rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-40"
                >
                  {inspector.mode === "edit"
                    ? "Update Relationship"
                    : "Add Relationship"}
                </button>
                {inspector.mode === "edit" && (
                  <button
                    type="button"
                    disabled={inspectorSubmitting}
                    onClick={() =>
                      void handleInspectorDelete(inspector.relationshipId)
                    }
                    className="w-full rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/20 disabled:opacity-40"
                  >
                    Delete Relationship
                  </button>
                )}
              </div>
            </form>
          </aside>
        )}
      </div>
    </div>
  );
}
